import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Type, validateToolArguments } from "@earendil-works/pi-ai";
import { Permissions, type PermissionDecision } from "../agent/permissions.ts";
import { Hooks, type HookOptions } from "./hooks.ts";
import type { Tool, ToolInput } from "./tool.ts";

export interface ToolExecutorOptions extends HookOptions {
  permissions: Permissions;
  onContext?(text: string): void;
  onPreventContinuation?(): void;
}
export class ToolPermissionError extends Error {
  constructor(public decision: PermissionDecision) { super(decision.reason ?? "Tool permission denied"); this.name = "ToolPermissionError"; }
}

/** Reconstructed lifecycle from U2/kwr/Hbr; source-specific cloud/classifier services are omitted. */
export class ToolExecutor {
  readonly hooks: Hooks;
  constructor(public options: ToolExecutorOptions) { this.hooks = new Hooks(options); }
  private async validate(tool: Tool, input: ToolInput, signal: AbortSignal, toolUseId: string, rewrite = false): Promise<ToolInput> {
    signal.throwIfAborted();
    const parsed = validateToolArguments({ ...tool, parameters: Type.Unsafe(tool.parameters) },
      { type: "toolCall", id: toolUseId, name: tool.name, arguments: input }) as ToolInput;
    // Pi intentionally coerces model arguments. A hook must supply valid typed input itself.
    if (rewrite && !isDeepStrictEqual(input, parsed)) throw new Error("Hook updatedInput failed strict schema validation (coercion required)");
    await tool.validateInput?.(parsed, { signal, toolUseId });
    signal.throwIfAborted();
    return parsed;
  }
  async execute(tool: Tool, input: ToolInput, context: { signal?: AbortSignal; toolUseId?: string } = {}): Promise<string> {
    const signal = context.signal ?? new AbortController().signal;
    const toolUseId = context.toolUseId ?? randomUUID();
    let args = input;
    let called = false;
    let completed = false;
    const runHook = async (event: Parameters<Hooks["run"]>[0]["event"], extra: { output?: string; error?: string } = {}) => {
      const result = await this.hooks.run({ event, tool: tool.name, toolUseId, input: args, ...extra }, signal);
      for (const text of result.context) this.options.onContext?.(text);
      if (result.preventContinuation) this.options.onPreventContinuation?.();
      return result;
    };
    try {
      args = await this.validate(tool, args, signal, toolUseId);
      const pre = await runHook("PreToolUse");
      if (pre.updatedInput !== undefined) args = await this.validate(tool, pre.updatedInput, signal, toolUseId, true);
      let decision = await this.options.permissions.evaluate(tool, args, signal);
      if (pre.decision === "deny" || pre.preventContinuation) decision = { behavior: "deny", source: "hook", reason: pre.reason ?? "Blocked by PreToolUse hook" };
      else if (pre.decision === "ask" && decision.behavior !== "deny") decision = {
        behavior: "ask", source: "hook", protected: true, reason: pre.reason ?? "PreToolUse hook requires approval" };
      else if (pre.decision === "allow" && decision.behavior === "ask" && !decision.protected)
        decision = { behavior: "allow", source: "hook", reason: pre.reason };
      if (decision.behavior === "ask") {
        const request = await runHook("PermissionRequest");
        if (request.updatedInput !== undefined) {
          args = await this.validate(tool, request.updatedInput, signal, toolUseId, true);
          const rewritten = await this.options.permissions.evaluate(tool, args, signal);
          if (rewritten.behavior === "deny" || rewritten.behavior === "ask" && rewritten.protected) decision = rewritten;
        }
        if (decision.behavior !== "deny" && request.decision === "deny") decision = {
          behavior: "deny", source: "hook", reason: request.reason };
        else if (decision.behavior === "ask" && request.decision === "allow" && !decision.protected) decision = {
          behavior: request.decision, source: "hook", reason: request.reason };
      }
      decision = await this.options.permissions.resolve(tool, args, signal, decision);
      if (decision.behavior !== "allow") {
        await runHook("PermissionDenied", { error: decision.reason ?? "Permission denied" });
        throw new ToolPermissionError(decision);
      }
      signal.throwIfAborted();
      called = true;
      const output = await tool.execute(args, { signal, toolUseId });
      completed = true;
      signal.throwIfAborted();
      const post = await runHook("PostToolUse", { output });
      // Post-tool hooks observe completed side effects. A denial cannot undo execution.
      if (post.decision === "deny") this.options.onPreventContinuation?.();
      return post.updatedOutput ?? output;
    } catch (error) {
      // Only execution failures have a PostToolUseFailure event. Do not mislabel a preflight denial.
      if (called && !completed && !signal.aborted) {
        const message = error instanceof Error ? error.message : String(error);
        try { await runHook("PostToolUseFailure", { error: message }); }
        catch (hookError) { throw new AggregateError([error, hookError], "Tool execution and failure hook failed"); }
      }
      throw error;
    }
  }
}

import { spawn } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import type { ToolInput } from "./tool.ts";

export const hookEvents = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PermissionRequest", "PermissionDenied",
  "PostToolUse", "PostToolUseFailure", "PostToolBatch", "Stop", "SessionEnd", "PreCompact", "PostCompact",
  "SubagentStart", "SubagentStop"] as const;
export type HookEvent = typeof hookEvents[number];
export interface HookInput {
  event: HookEvent;
  tool?: string;
  toolUseId?: string;
  input?: ToolInput;
  output?: string;
  error?: string;
  prompt?: string;
  sessionId?: string;
  transcriptPath?: string;
  agentType?: string;
  stopHookActive?: boolean;
}
export interface HookResult {
  decision?: "allow" | "ask" | "deny";
  reason?: string;
  updatedInput?: ToolInput;
  updatedOutput?: string;
  additionalContext?: string;
  preventContinuation?: boolean;
}
export interface HookDefinition {
  event: HookEvent;
  tool?: string;
  name?: string;
  source?: "managed" | "user";
  timeoutMs?: number;
  onFailure?: "block" | "continue";
  /** Trusted local hook, outside the tool sandbox, inheriting the harness environment. JSON goes on stdin. */
  command?: string;
  callback?(input: HookInput, signal: AbortSignal): HookResult | Promise<HookResult>;
}
export interface HookObservation { event: HookEvent; name: string; result?: HookResult; error?: string }
export interface HookOptions {
  hooks?: HookDefinition[];
  cwd?: string;
  /** Extra variables for explicitly configured command hooks. Values are never recorded. */
  env?: Record<string, string>;
  onHook?(observation: HookObservation): void;
}
export interface HookRunResult extends HookResult { results: HookResult[]; context: string[] }

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
/** Accept both the local callback contract and the recovered hook JSON envelope. */
export function parseHookResult(value: unknown, event: HookEvent): HookResult {
  if (!object(value)) throw new Error("Hook output must be a JSON object");
  const specific = value.hookSpecificOutput;
  if (specific !== undefined && !object(specific)) throw new Error("hookSpecificOutput must be an object");
  if (object(specific) && specific.hookEventName !== event) throw new Error("Hook output names a different event");
  const permission = object(specific) && object(specific.decision) ? specific.decision : undefined;
  const rawDecision = permission?.behavior ?? (object(specific) ? specific.permissionDecision : undefined)
    ?? value.decision;
  const decision = rawDecision === "approve" ? "allow" : rawDecision === "block" ? "deny" : rawDecision;
  if (decision !== undefined && decision !== "allow" && decision !== "ask" && decision !== "deny")
    throw new Error("Unsupported hook decision");
  const result: HookResult = {};
  if (decision !== undefined) result.decision = decision;
  const fields: [Exclude<keyof HookResult, "decision">, unknown][] = [
    ["reason", permission?.message ?? (object(specific) ? specific.permissionDecisionReason : undefined) ?? value.reason],
    ["updatedInput", permission?.updatedInput ?? (object(specific) ? specific.updatedInput : undefined) ?? value.updatedInput],
    ["updatedOutput", (object(specific) ? specific.updatedToolOutput : undefined) ?? value.updatedOutput],
    ["additionalContext", (object(specific) ? specific.additionalContext : undefined) ?? value.additionalContext],
    ["preventContinuation", value.continue === false ? true : value.preventContinuation],
  ];
  for (const [key, data] of fields) {
    if (data === undefined) continue;
    if (key === "updatedInput") {
      if (!object(data)) throw new Error("Hook updatedInput must be an object");
      result.updatedInput = data as ToolInput;
    } else if (key === "preventContinuation") {
      if (typeof data !== "boolean") throw new Error("Hook preventContinuation must be a boolean");
      result.preventContinuation = data;
    } else {
      if (typeof data !== "string") throw new Error(`Hook ${key} must be a string`);
      result[key] = data;
    }
  }
  return result;
}

async function commandHook(command: string, input: HookInput, signal: AbortSignal, options: HookOptions): Promise<unknown> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn("/bin/sh", ["-c", command], { cwd: options.cwd, env: { ...process.env, ...options.env },
      detached: true, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "", stderr = "", failure: Error | undefined;
    const kill = () => { if (child.pid) { try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); } } };
    const abort = () => { failure = new Error("Hook cancelled or timed out"); kill(); };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    const capture = (part: string, error: boolean) => {
      if (stdout.length + stderr.length + part.length > 128_000) { failure = new Error("Hook output exceeds 128000 characters"); kill(); return; }
      if (error) stderr += part; else stdout += part;
    };
    child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
    child.stdout.on("data", part => capture(part, false)); child.stderr.on("data", part => capture(part, true));
    child.on("error", error => { failure = error; });
    child.on("close", code => {
      signal.removeEventListener("abort", abort);
      if (failure) { reject(failure); return; }
      if (code === 2) { resolve({ decision: "deny", reason: stderr.trim() || "Blocked by hook" }); return; }
      if (code !== 0) { reject(new Error(`Hook exited ${code}: ${stderr.trim()}`)); return; }
      try { resolve(stdout.trim() ? JSON.parse(stdout) : {}); } catch { reject(new Error("Hook stdout must be valid JSON")); }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify({ ...input, hook_event_name: input.event, tool_name: input.tool,
      tool_input: input.input, tool_use_id: input.toolUseId, tool_response: input.output }) + "\n");
  });
}

/** Runs only explicitly supplied hooks. No project hook files are discovered implicitly. */
export class Hooks {
  constructor(public options: HookOptions = {}) {}
  async run(input: HookInput, signal: AbortSignal): Promise<HookRunResult> {
    const aggregate: HookRunResult = { results: [], context: [] };
    const hooks = [...this.options.hooks ?? []].filter(hook => hook.event === input.event &&
      (!hook.tool || hook.tool === input.tool || hook.tool === "*")).sort((a, b) =>
      Number(b.source === "managed") - Number(a.source === "managed"));
    for (const hook of hooks) {
      signal.throwIfAborted();
      const timeout = hook.timeoutMs ?? 30_000;
      if (!Number.isFinite(timeout) || timeout <= 0) throw new Error("Hook timeout must be positive");
      const controller = new AbortController();
      const abort = () => controller.abort(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      const timer = setTimeout(() => controller.abort(new Error("Hook timed out")), timeout);
      const name = hook.name ?? hook.command ?? "callback";
      let result: HookResult;
      try {
        if (Boolean(hook.command) === Boolean(hook.callback)) throw new Error("Configure exactly one hook command or callback");
        const pending = hook.callback ? Promise.resolve(hook.callback(structuredClone(input), controller.signal))
          : commandHook(hook.command!, input, controller.signal, this.options);
        // Callbacks must cooperate with cancellation; returning early could allow a late side effect.
        result = parseHookResult(await pending, input.event);
        controller.signal.throwIfAborted();
        this.options.onHook?.({ event: input.event, name, result });
      } catch (error) {
        signal.throwIfAborted();
        const message = error instanceof Error ? error.message : String(error);
        this.options.onHook?.({ event: input.event, name, error: message });
        if (hook.onFailure === "continue") continue;
        throw new Error(`${input.event} hook ${name} failed: ${message}`);
      } finally { clearTimeout(timer); signal.removeEventListener("abort", abort); }
      aggregate.results.push(result);
      if (result.additionalContext) aggregate.context.push(result.additionalContext);
      // Approval belongs to the input it reviewed. Later rewrites do not inherit that approval.
      if (result.updatedInput !== undefined && aggregate.decision === "allow" &&
        !isDeepStrictEqual(result.updatedInput, aggregate.updatedInput ?? input.input)) {
        delete aggregate.decision; delete aggregate.reason;
      }
      if (result.updatedInput !== undefined) aggregate.updatedInput = result.updatedInput;
      if (result.updatedOutput !== undefined) aggregate.updatedOutput = result.updatedOutput;
      if (result.preventContinuation) aggregate.preventContinuation = true;
      const rank = { allow: 1, ask: 2, deny: 3 };
      if (result.decision && rank[result.decision] > (aggregate.decision ? rank[aggregate.decision] : 0)) {
        aggregate.decision = result.decision; aggregate.reason = result.reason;
      }
    }
    return aggregate;
  }
}

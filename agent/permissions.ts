import type { JsonValue } from "./messages.ts";
import type { Tool, ToolInput, ToolPermissionDecision } from "../tools/tool.ts";

export const permissionModes = ["default", "acceptEdits", "plan", "bypassPermissions"] as const;
export type PermissionMode = typeof permissionModes[number];
export interface RuntimeInteraction {
  confirm(request: { tool: string; arguments: Record<string, JsonValue>; signal: AbortSignal }): Promise<boolean>;
  ask(request: { question: string; options: string[]; signal: AbortSignal }): Promise<string>;
}
export interface PermissionRule {
  tool: string;
  behavior: "allow" | "ask" | "deny";
  /** String globs on named argument values, not shell-command parsing. */
  arguments?: Record<string, string>;
  source?: string;
}
export interface PermissionDecision extends Omit<ToolPermissionDecision, "behavior"> {
  behavior: "allow" | "ask" | "deny";
  source: "rule" | "tool" | "mode" | "interaction" | "hook" | "default";
  rule?: PermissionRule;
}
export interface PermissionOptions { rules?: PermissionRule[] }

function matches(pattern: string, value: string): boolean {
  return new RegExp(`^${pattern.split("*").map(part => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[\\s\\S]*")}$`).test(value);
}
function ruleMatches(rule: PermissionRule, tool: Tool, args: ToolInput): boolean {
  return [tool.name, ...tool.aliases ?? []].some(name => matches(rule.tool, name)) && Object.entries(rule.arguments ?? {}).every(([field, pattern]) =>
    typeof args[field] === "string" && matches(pattern, args[field] as string));
}

/** Source-derived subset of hCn (2.1.301). Remote/classifier exceptions are not reconstructed. */
export class Permissions {
  interaction?: RuntimeInteraction;
  rules: PermissionRule[];
  constructor(public mode: PermissionMode = "default", options: PermissionOptions = {}) {
    this.rules = [...options.rules ?? []];
  }
  advertises(tool: Tool): boolean {
    return this.mode !== "plan" || tool.access === "read" || tool.access === "session";
  }
  async evaluate(tool: Tool, args: ToolInput, signal: AbortSignal): Promise<PermissionDecision> {
    signal.throwIfAborted();
    const ruleFor = (behavior: PermissionRule["behavior"]) => this.rules.find(rule => rule.behavior === behavior && ruleMatches(rule, tool, args));
    const byRule = (rule: PermissionRule): PermissionDecision => ({ behavior: rule.behavior, source: "rule", rule,
      protected: rule.behavior === "ask", reason: `${rule.behavior} rule for ${tool.name}` });
    const deny = ruleFor("deny");
    if (deny) return byRule(deny);
    let checked: ToolPermissionDecision = { behavior: "passthrough" };
    try { checked = await tool.checkPermissions?.(args, { signal }) ?? checked; }
    catch (error) {
      signal.throwIfAborted();
      return { behavior: "deny", source: "tool", protected: true,
        reason: `Permission check failed for ${tool.name}: ${error instanceof Error ? error.message : String(error)}` };
    }
    signal.throwIfAborted();
    if (checked.behavior === "deny") return { ...checked, behavior: "deny", source: "tool" };
    // This harness withholds effectful tools in plan mode instead of offering a write approval.
    if (!this.advertises(tool)) return { behavior: "deny", source: "mode", protected: true, reason: `${tool.name} is unavailable in plan mode` };
    const ask = ruleFor("ask");
    if (ask) return byRule(ask);
    if (tool.requiresUserInteraction || tool.effectiveMaxPermission === "ask") return {
      behavior: "ask", source: "tool", protected: true, reason: `${tool.name} requires user interaction` };
    if (checked.behavior === "ask" && checked.protected) return { ...checked, behavior: "ask", source: "tool" };
    const access = tool.access ?? "execute";
    if (!tool.excludedFromModeBypass && (this.mode === "bypassPermissions" || this.mode === "acceptEdits" && access === "write"))
      return { behavior: "allow", source: "mode", reason: this.mode };
    if (checked.behavior === "ask") return { ...checked, behavior: "ask", source: "tool" };
    const allow = ruleFor("allow");
    if (allow) return byRule(allow);
    if (checked.behavior === "allow") return { ...checked, behavior: "allow", source: "tool" };
    if (access === "read" || access === "session") return { behavior: "allow", source: "default" };
    return { behavior: "ask", source: "default", reason: `Permission required for ${tool.name}` };
  }
  async resolve(tool: Tool, args: ToolInput, signal: AbortSignal, initial?: PermissionDecision): Promise<PermissionDecision> {
    const decision = initial ?? await this.evaluate(tool, args, signal);
    signal.throwIfAborted();
    if (decision.behavior !== "ask") return decision;
    if (!this.interaction) return { behavior: "deny", source: "interaction", reason:
      `Permission required for ${tool.name}. Use the TUI or configure permissionMode explicitly.` };
    const allowed = await this.interaction.confirm({ tool: tool.name, arguments: args, signal });
    signal.throwIfAborted();
    return { behavior: allowed ? "allow" : "deny", source: "interaction", reason: allowed ? "User approved" :
      `User denied ${tool.name}. Do not retry the same action.` };
  }
  async authorize(tool: Tool, args: ToolInput, signal: AbortSignal): Promise<void> {
    const decision = await this.resolve(tool, args, signal);
    if (decision.behavior !== "allow") throw new Error(decision.reason ?? `Permission denied for ${tool.name}`);
  }
}

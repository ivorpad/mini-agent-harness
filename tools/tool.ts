import type { JsonValue } from "../agent/messages.ts";

export type ToolInput = Record<string, JsonValue>;
export interface ToolContext { signal?: AbortSignal; toolUseId?: string }
export type ToolPermissionDecision = {
  behavior: "allow" | "ask" | "deny" | "passthrough";
  reason?: string;
  /** A tool safety or host requirement that mode/rule allowances must not waive. */
  protected?: boolean;
};
export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, JsonValue>;
}
export interface Tool extends ToolDefinition {
  aliases?: string[];
  isEnabled?(): boolean;
  access?: "read" | "write" | "execute" | "session";
  requiresUserInteraction?: boolean;
  excludedFromModeBypass?: boolean;
  effectiveMaxPermission?: "allow" | "ask";
  validateInput?(arguments_: ToolInput, context: ToolContext): void | Promise<void>;
  checkPermissions?(arguments_: ToolInput, context: ToolContext): ToolPermissionDecision | Promise<ToolPermissionDecision>;
  execute(arguments_: ToolInput, context?: ToolContext): Promise<string>;
}

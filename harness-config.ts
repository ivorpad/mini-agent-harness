import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { ThinkingLevel } from "./agent/types.ts";
import type { HookDefinition } from "./tools/hooks.ts";
import { hookEvents } from "./tools/hooks.ts";
import type { PermissionRule } from "./agent/permissions.ts";
import type { PromptAssemblyOptions } from "./agent/prompt-reconstruction.ts";
import type { InstructionMode } from "./agent/project-instructions.ts";
import type { McpServerConfig } from "./tools/mcp-tools.ts";
import { permissionModes, type PermissionMode } from "./agent/permissions.ts";

export const thinkingLevels: ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
export interface HarnessConfig {
  model?: string;
  tools?: string[];
  skills?: string[];
  skillPaths?: string[];
  promptPaths?: string[];
  systemPrompt?: string;
  appendSystemPrompt?: string;
  thinkingLevel?: ThinkingLevel;
  maxRounds?: number;
  permissionMode?: PermissionMode;
  compactThreshold?: number;
  hooks?: HookDefinition[];
  permissionRules?: PermissionRule[];
  memoryDirectory?: string;
  sessionFile?: string;
  fallbackModels?: string[];
  instructionMode?: InstructionMode;
  promptProfile?: PromptAssemblyOptions["profile"];
  outputStyle?: PromptAssemblyOptions["outputStyle"];
  promptGates?: PromptAssemblyOptions["gates"];
  mcpServers?: Record<string, McpServerConfig>;
}

function object(value: unknown, keys?: string[]): asserts value is Record<string, any> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected configuration object");
  if (keys) for (const key of Object.keys(value)) if (!keys.includes(key)) throw new Error(`Unknown configuration field: ${key}`);
}
function stringMap(value: unknown): void {
  object(value);
  if (Object.values(value).some(entry => typeof entry !== "string")) throw new Error("Expected string configuration values");
}

export async function loadConfig(cwd: string): Promise<HarnessConfig> {
  let text: string;
  try { text = await readFile(resolve(cwd, ".harness.json"), "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}; throw error; }
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(".harness.json must contain an object");
  const config = value as Record<string, unknown>;
  for (const [key, item] of Object.entries(config)) {
    if (["model", "systemPrompt", "appendSystemPrompt", "memoryDirectory", "sessionFile"].includes(key)) {
      if (typeof item !== "string") throw new Error(`${key} must be a string`);
    } else if (["tools", "skills", "skillPaths", "promptPaths", "fallbackModels"].includes(key)) {
      if (!Array.isArray(item) || !item.every(value => typeof value === "string")) throw new Error(`${key} must be a string array`);
    } else if (key === "hooks") {
      if (!Array.isArray(item)) throw new Error("hooks must be an array");
      for (const hook of item) {
        object(hook, ["event", "tool", "name", "command", "timeoutMs", "onFailure"]);
        if (!hookEvents.includes(hook.event) || typeof hook.command !== "string" || !hook.command.trim()) throw new Error("Each hook needs a known event and nonempty command");
        for (const field of ["tool", "name"]) if (hook[field] !== undefined && typeof hook[field] !== "string") throw new Error(`Hook ${field} must be a string`);
        if (hook.timeoutMs !== undefined && (!Number.isFinite(hook.timeoutMs) || hook.timeoutMs <= 0)) throw new Error("Hook timeoutMs must be positive");
        if (hook.onFailure !== undefined && !["block", "continue"].includes(hook.onFailure)) throw new Error("Invalid hook onFailure");
      }
    } else if (key === "permissionRules") {
      if (!Array.isArray(item)) throw new Error("permissionRules must be an array");
      for (const rule of item) {
        object(rule, ["tool", "behavior", "arguments"]);
        if (typeof rule.tool !== "string" || !["allow", "ask", "deny"].includes(rule.behavior)) throw new Error("Invalid permission rule");
        if (rule.arguments !== undefined) stringMap(rule.arguments);
      }
    } else if (key === "mcpServers") {
      object(item);
      for (const server of Object.values(item)) {
        object(server, ["command", "args", "env", "timeoutMs"]);
        if (typeof server.command !== "string" || !server.command) throw new Error("MCP command is required");
        if (server.args !== undefined && (!Array.isArray(server.args) || !server.args.every((arg: unknown) => typeof arg === "string"))) throw new Error("MCP args must be strings");
        if (server.env !== undefined) stringMap(server.env);
        if (server.timeoutMs !== undefined && (!Number.isFinite(server.timeoutMs) || server.timeoutMs <= 0)) throw new Error("MCP timeoutMs must be positive");
      }
    } else if (key === "instructionMode") {
      if (!["fallback", "both", "claude", "agents"].includes(item as string)) throw new Error("Invalid instructionMode");
    } else if (key === "promptProfile") {
      if (!["standard", "lean", "tagged", "tagged-lean"].includes(item as string)) throw new Error("Invalid promptProfile");
    } else if (key === "outputStyle") {
      object(item, ["name", "prompt", "keepCodingInstructions"]);
      if (typeof item.name !== "string" || typeof item.prompt !== "string" || item.keepCodingInstructions !== undefined && typeof item.keepCodingInstructions !== "boolean") throw new Error("Invalid outputStyle");
    } else if (key === "promptGates") {
      const variants: Record<string, string[]> = { communication: ["default", "detailed", "turn-updates"], sourceModelIdentity: ["fable-5", "fable-5.1"], delegation: ["default", "explicit", "disabled"] };
      const flags = ["finalTextOnly", "taskContinuity", "toolParameterJson", "verifiedVsAssumed", "actWithoutRederiving", "deliveringWork", "corrections", "effortGuidance", "writingGuidance", "autonomy", "focus", "reducedDelegation"];
      object(item, [...Object.keys(variants), ...flags]);
      for (const [field, setting] of Object.entries(item)) {
        if (variants[field] ? !variants[field]!.includes(setting as string) : typeof setting !== "boolean") throw new Error(`Invalid prompt gate: ${field}`);
      }
    } else if (key === "thinkingLevel") {
      if (!thinkingLevels.includes(item as ThinkingLevel)) throw new Error("Invalid thinkingLevel");
    } else if (key === "permissionMode") {
      if (!permissionModes.includes(item as PermissionMode)) throw new Error("Invalid permissionMode");
    } else if (key === "compactThreshold") {
      if (typeof item !== "number" || !Number.isSafeInteger(item) || item < 1000) throw new Error("compactThreshold must be at least 1000 characters");
    } else if (key === "maxRounds") {
      if (typeof item !== "number" || !Number.isSafeInteger(item) || item < 1) throw new Error("maxRounds must be a positive integer");
    } else throw new Error(`Unknown .harness.json setting: ${key}`);
  }
  return config as HarnessConfig;
}

export function modelId(value: string): [string, string] {
  const separator = value.indexOf("/");
  if (separator < 1 || separator === value.length - 1) throw new Error("Use provider/model, for example openai/gpt-6.1-sol");
  return [value.slice(0, separator), value.slice(separator + 1)];
}

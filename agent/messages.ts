import type { AssistantMessage as PiAssistantMessage } from "@earendil-works/pi-ai";

export type JsonValue = null | boolean | number | string | JsonValue[]
  | { [key: string]: JsonValue };

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, JsonValue>;
  argumentsError?: string;
}

export type Message =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[]; native?: PiAssistantMessage }
  | { role: "tool"; content: string; toolCallId: string; isError?: boolean };

export function isMessage(value: unknown): value is Message {
  if (typeof value !== "object" || value === null) return false;
  const message = value as Record<string, unknown>;
  if (typeof message.content !== "string") return false;
  switch (message.role) {
    case "system":
    case "user":
      return true;
    case "assistant":
      return (message.toolCalls === undefined
        || (Array.isArray(message.toolCalls) && message.toolCalls.every(isToolCall)))
        && (message.native === undefined || isNativeAssistant(message.native));
    case "tool":
      return typeof message.toolCallId === "string" && message.toolCallId.length > 0
        && (message.isError === undefined || typeof message.isError === "boolean");
    default:
      return false;
  }
}

function isNativeAssistant(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const native = value as Record<string, unknown>;
  return native.role === "assistant" && typeof native.api === "string" && typeof native.provider === "string"
    && typeof native.model === "string" && Array.isArray(native.content)
    && native.content.every(block => {
      if (!block || typeof block !== "object") return false;
      if (block.type === "text") return typeof block.text === "string";
      if (block.type === "thinking") return typeof block.thinking === "string";
      return block.type === "toolCall" && isToolCall(block);
    });
}

export function isToolCall(value: unknown): value is ToolCall {
  if (typeof value !== "object" || value === null) return false;
  const call = value as Record<string, unknown>;
  return typeof call.id === "string" && call.id.length > 0
    && typeof call.name === "string" && call.name.length > 0
    && typeof call.arguments === "object" && call.arguments !== null
    && !Array.isArray(call.arguments) && isJsonValue(call.arguments)
    && (call.argumentsError === undefined || typeof call.argumentsError === "string");
}

function isJsonValue(value: unknown): value is JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  if (typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return false;
  return Object.values(value).every(isJsonValue);
}

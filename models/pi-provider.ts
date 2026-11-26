import type { ModelRuntime as PiModelRuntime } from "@earendil-works/pi-coding-agent";
import { Type, type Api, type Model, type Message as PiMessage, type AssistantMessage as PiAssistant } from "@earendil-works/pi-ai";
import { isMessage, isToolCall, type Message, type ToolCall } from "../agent/messages.ts";
import type { AssistantMessage, RequestOptions } from "./providers.ts";

// Keep Pi's native assistant blocks when replaying reasoning and tool signatures.
export function toPiMessages(model: Model<Api>, messages: Message[]): PiMessage[] {
  const calls = new Map<string, string>();
  return messages.map((message): PiMessage => {
    if (message.role === "tool") return {
      role: "toolResult", toolCallId: message.toolCallId,
      toolName: calls.get(message.toolCallId) ?? "unknown", content: [{ type: "text", text: message.content }],
      isError: message.isError ?? false, timestamp: 0,
    };
    if (message.role !== "assistant") return { ...message, timestamp: 0 };
    for (const call of message.toolCalls ?? []) calls.set(call.id, call.name);
    if (message.native) return message.native;
    return {
      role: "assistant", api: model.api, provider: model.provider, model: model.id,
      content: [
        ...(message.content ? [{ type: "text" as const, text: message.content }] : []),
        ...(message.toolCalls ?? []).map(call => ({ type: "toolCall" as const, ...call })),
      ],
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: message.toolCalls?.length ? "toolUse" : "stop", timestamp: 0,
    };
  });
}

export function fromPiMessage(message: PiAssistant): AssistantMessage {
  if (message.stopReason === "error" || message.stopReason === "aborted") {
    throw new Error(message.errorMessage ?? `Model request ${message.stopReason}`);
  }
  if (message.stopReason === "deferred") throw new Error("Deferred responses are not supported by this harness");
  const toolCalls: ToolCall[] = message.content.filter(block => block.type === "toolCall")
    .map(call => validatedCall(call));
  const result: AssistantMessage = {
    role: "assistant", content: message.content.filter(block => block.type === "text").map(block => block.text).join(""),
    ...(toolCalls.length ? { toolCalls } : {}), native: structuredClone(message),
  };
  if (!isMessage(result)) throw new Error("Pi returned an invalid assistant message");
  return result;
}

function validatedCall(value: unknown): ToolCall {
  if (!isToolCall(value)) throw new Error("Invalid Pi tool call");
  return { id: value.id, name: value.name, arguments: value.arguments,
    ...(value.argumentsError !== undefined ? { argumentsError: value.argumentsError } : {}) };
}

export async function completeWithPi(
  runtime: Pick<PiModelRuntime, "streamSimple">, model: Model<Api>, messages: Message[], options: RequestOptions,
): Promise<AssistantMessage> {
  const stream = runtime.streamSimple(model, {
    systemPrompt: options.systemPrompt,
    messages: toPiMessages(model, messages),
    tools: options.tools?.map(tool => ({ ...tool, parameters: Type.Unsafe(tool.parameters) })),
  }, { signal: options.signal, reasoning: options.thinkingLevel === "off" ? undefined : options.thinkingLevel,
    sessionId: options.sessionId });
  const argumentsText = new Map<string, string>();
  for await (const event of stream) {
    if (event.type === "text_delta") options.onTextDelta?.(event.delta);
    if (event.type === "toolcall_start" || event.type === "toolcall_delta") {
      const call = event.partial.content[event.contentIndex];
      if (call?.type !== "toolCall") continue;
      if (event.type === "toolcall_start") {
        argumentsText.set(call.id, "");
        options.onToolCallEvent?.({ type: "toolcall_start", toolCallId: call.id, toolName: call.name, argumentsText: "" });
      } else {
        const text = (argumentsText.get(call.id) ?? "") + event.delta;
        argumentsText.set(call.id, text);
        options.onToolCallEvent?.({ type: "toolcall_delta", toolCallId: call.id, toolName: call.name,
          delta: event.delta, argumentsText: text });
      }
    }
    if (event.type === "toolcall_end") options.onToolCallEvent?.({ type: "toolcall_end", toolCall: validatedCall(event.toolCall) });
    if (event.type === "error") throw new Error(event.error.errorMessage ?? `Model request ${event.reason}`);
  }
  options.signal?.throwIfAborted();
  return fromPiMessage(await stream.result());
}

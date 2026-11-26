// Exact string constants recovered from Claude Code 2.1.301.
// Import trace: chunk-69x01yat.js -> chunk-b39hwker.js.
// These values do not reproduce the upstream caller gates or recovery lifecycle.
export const recoveryPrompts = {
  // cdn: chunk-b39hwker.js, UTF-16 [10899, 10995), binary [196743970, 196744066).
  invalidToolCall: "The previous response failed to produce a valid tool call. Please retry the tool call now.",
  // udn: chunk-b39hwker.js, UTF-16 [11070, 11176), binary [196744141, 196744247).
  invisibleResponse: "[Your previous response had no visible output. Please continue and produce a user-visible response.]",
  // hht: chunk-b39hwker.js, UTF-16 [11873, 12070), binary [196744944, 196745141).
  outputLimit: "Output token limit hit. Resume directly — no apology, no recap of what you were doing. Pick up mid-thought if that is where the cut happened. Break remaining work into smaller pieces.",
  // yht: chunk-b39hwker.js, UTF-16 [12071, 12416), binary [196745142, 196745487).
  thinkingLimit: "Output token limit hit while you were still reasoning, before this response produced any text or tool call. That reasoning was not kept and is not part of this conversation, so there is nothing to resume. Continue from the conversation above: reason much more briefly and produce your answer or next tool call well within the output limit.",
  // Z$t: chunk-b39hwker.js, UTF-16 [13114, 13290), binary [196746185, 196746361).
  interruptedStream: "Your response above was cut off mid-stream. Resume directly from where it stops — no apology, no recap. If none of it survived, answer the request from the start.",
  // eUt: chunk-b39hwker.js, UTF-16 [13291, 13478), binary [196746362, 196746549).
  interruptedStreamReplace: "Your response above was cut off mid-stream and only your next message is delivered. Write the complete response again from the start — no apology, no mention of the cut-off.",
} as const;

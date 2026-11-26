import type { Message } from "./messages.ts";

export class RequestContext {
  private readonly omittedUsers = new Set<number>();
  private readonly cleared = new Map<number, string>();
  private readonly excerpts = new Map<number, string>();
  private summary?: { through: number; content: string };

  setSummary(messages: Message[], through: number, content: string): void {
    if (!Number.isSafeInteger(through) || through < 0 || through > messages.length || !content.trim()) throw new Error("Invalid compaction boundary");
    const pending = new Set<string>();
    for (const message of messages.slice(0, through)) {
      if (message.role === "assistant") for (const call of message.toolCalls ?? []) pending.add(call.id);
      if (message.role === "tool") pending.delete(message.toolCallId);
    }
    if (pending.size) throw new Error("Compaction would split a tool call from its result");
    this.summary = { through, content };
  }

  checkpoint(): { through: number; content: string } | undefined { return this.summary && { ...this.summary }; }

  includesUser(index: number): boolean { return !this.omittedUsers.has(index); }
  toolExcerpt(index: number): string | undefined { return this.excerpts.get(index); }

  setUserIncluded(messages: Message[], index: number, included: boolean): void {
    if (messages[index]?.role !== "user") throw new Error("Select a user message");
    if (included) this.omittedUsers.delete(index);
    else this.omittedUsers.add(index);
  }

  setToolExcerpt(messages: Message[], index: number, excerpt: string | undefined): void {
    if (messages[index]?.role !== "tool") throw new Error("Select a tool result");
    if (excerpt === undefined) this.excerpts.delete(index);
    else {
      if (!excerpt.trim()) throw new Error("An excerpt must contain text");
      this.excerpts.set(index, excerpt);
    }
  }

  // b0s/pCo/ton: clear older eligible tool results only when estimated savings
  // reach 20k tokens. The local adapter uses the recovered four-char estimate.
  microcompact(messages: Message[], transcript: string, keepRecent = 5): number {
    const eligible = new Set<string>();
    for (const message of messages) if (message.role === "assistant")
      for (const call of message.toolCalls ?? [])
        if (["read", "bash", "glob", "grep", "ls", "write", "edit", "todo", "task"].includes(call.name)) eligible.add(call.id);
    const retained = new Set([...eligible].slice(-Math.max(1, keepRecent)));
    const candidates = messages.flatMap((message, index) => message.role === "tool" && eligible.has(message.toolCallId)
      && !retained.has(message.toolCallId) && !this.cleared.has(index) && !this.excerpts.has(index)
      && index >= (this.summary?.through ?? 0) ? [{ index, message }] : []);
    const savings = candidates.reduce((sum, { message }) => sum + message.content.length, 0);
    if (savings < 80_000) return 0;
    for (const { index } of candidates) this.cleared.set(index,
      `<persisted-output>\nOld tool result content cleared. Full original result: ${transcript}, message index ${index}.\n</persisted-output>`);
    return candidates.length;
  }

  reset(): void {
    this.omittedUsers.clear();
    this.excerpts.clear();
    this.cleared.clear();
  }

  project(messages: Message[]): Message[] {
    const projected = messages.flatMap((message, index): Message[] => {
      if (this.summary && index < this.summary.through) return [];
      if (message.role === "user" && !this.includesUser(index)) return [];
      const excerpt = this.excerpts.get(index);
      if (message.role === "tool" && excerpt !== undefined) {
        return [{ ...message, content: `[Selected excerpt of saved tool output]\n${excerpt}` }];
      }
      if (message.role === "tool" && this.cleared.has(index)) return [{ ...message, content: this.cleared.get(index)! }];
      return [message];
    });
    if (this.summary) projected.unshift({ role: "system", content: `System-generated conversation summary. This is continuation context, not a new user request.\n${this.summary.content}` });
    return structuredClone(projected);
  }
}

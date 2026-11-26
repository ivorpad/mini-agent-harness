import { afterAll, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRuntime as PiModelRuntime } from "@earendil-works/pi-coding-agent";
import { fauxProvider, fauxAssistantMessage, fauxToolCall, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { ModelRuntime } from "../models/model-runtime.ts";
import { createAgentSession, type CreateAgentSessionOptions } from "../agent/agent-session.ts";
import { RequestContext } from "../agent/request-context.ts";
import { continuationState, isContinuationState, renderContinuation } from "../agent/continuation.ts";
import { loadLocalMemory } from "../agent/local-memory.ts";
import { projectInstructions } from "../agent/project-instructions.ts";
import { Resources } from "../agent/resources.ts";
import type { Message } from "../agent/messages.ts";
import type { HookInput } from "../tools/hooks.ts";

// Real Pi request conversion/streaming, with an in-memory provider and no credentials.
const root = await realpath(await mkdtemp(join(tmpdir(), "loop-lifecycle-")));
afterAll(() => rm(root, { recursive: true, force: true }));
async function fixture(name: string, options: Partial<CreateAgentSessionOptions> = {}) {
  const cwd = join(root, name); await mkdir(cwd, { recursive: true });
  const native = await PiModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, refreshOnCreate: false });
  const faux = fauxProvider({ tokensPerSecond: 100_000 }); native.registerNativeProvider(faux.provider);
  const runtime = ModelRuntime.fromPi(native, { agentDir: join(cwd, "pi") });
  const base = { cwd, agentDir: join(cwd, "pi"), modelRuntime: runtime, model: runtime.getModel("faux", "faux-1"), skills: [], systemPrompt: "Lifecycle fixture", tools: [] };
  const { session } = await createAgentSession({ ...base, ...options });
  return { session, faux, base, cwd, runtime };
}
const reply = (text = "done") => fauxAssistantMessage(text);
const call = (name: string, args = {}) => fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });

test("SessionStart runs once, prompt hooks run per request, and SessionEnd closes once", async () => {
  const seen: string[] = [];
  const { session, faux } = await fixture("hooks", { hooks: ["SessionStart", "UserPromptSubmit", "Stop", "SessionEnd"].map(event => ({ event: event as HookInput["event"], callback(input) { seen.push(input.event); return {}; } })) });
  faux.setResponses([reply(), reply()]);
  await session.prompt("one"); await session.prompt("two"); await session.close(); await session.close();
  expect(seen).toEqual(["SessionStart", "UserPromptSubmit", "Stop", "UserPromptSubmit", "Stop", "SessionEnd"]);
  await expect(session.prompt("closed")).rejects.toThrow("closed");
});

test("Stop hook continuation is capped at eight and marks recursive Stop calls", async () => {
  const active: boolean[] = [];
  const { session, faux } = await fixture("stop-cap", { hooks: [{ event: "Stop", callback(input) { active.push(input.stopHookActive!); return { decision: "deny", reason: "Check again" }; } }] });
  faux.setResponses(Array.from({ length: 9 }, (_, i) => reply(`pass ${i}`)));
  expect((await session.prompt("work")).content).toBe("pass 8");
  expect(active).toEqual([false, ...Array(8).fill(true)]);
  expect(session.agent.state.messages.filter(m => m.role === "system" && m.content.startsWith("Stop hook"))).toHaveLength(8);
});

test("hook prevention leaves follow-ups queued and does not persist a rejected prompt", async () => {
  const { session, faux } = await fixture("prevent", { hooks: [
    { event: "UserPromptSubmit", callback: input => input.prompt === "blocked" ? { decision: "deny", reason: "blocked fixture" } : {} },
    { event: "Stop", callback: () => ({ preventContinuation: true }) },
  ] });
  await expect(session.prompt("blocked")).rejects.toThrow("blocked fixture");
  expect(session.agent.state.messages).toHaveLength(0);
  faux.setResponses([() => { session.followUp("later"); return reply(); }]);
  await session.prompt("allowed");
  expect(session.queueState()).toEqual({ steering: 0, followUps: 1 });
});

for (const mode of ["all", "one-at-a-time"] as const) test(`steering precedes Stop and follow-ups drain using ${mode}`, async () => {
  const { session, faux } = await fixture(`queue-${mode}`, { steeringMode: mode, followUpMode: mode });
  let stops = 0; session.executor.hooks.options.hooks = [{ event: "Stop", callback: () => { stops++; return {}; } }];
  faux.setResponses([
    () => { session.steer("steer one"); session.steer("steer two"); session.followUp("follow one"); session.followUp("follow two"); return reply("initial"); },
    ...Array.from({ length: mode === "all" ? 2 : 4 }, () => reply()),
  ]);
  await session.prompt("start");
  const messages = session.agent.state.messages;
  expect(messages.filter(m => m.role === "user").map(m => m.content)).toEqual(["start", "steer one", "steer two", "follow one", "follow two"]);
  expect(messages.filter(m => m.role === "assistant")).toHaveLength(mode === "all" ? 3 : 5);
  expect(stops).toBe(mode === "all" ? 2 : 3);
  expect(session.queueState()).toEqual({ steering: 0, followUps: 0 });
});

test("PreCompact denial preserves history and does not consume a summary response", async () => {
  const { session, faux } = await fixture("compact-deny", { hooks: [{ event: "PreCompact", callback: () => ({ decision: "deny", reason: "hold history" }) }] });
  faux.setResponses([reply("original"), reply("next request")]);
  await session.prompt("first");
  await expect(session.compact()).rejects.toThrow("hold history");
  expect(session.context.checkpoint()).toBeUndefined();
  await expect(readFile(session.sessionManager.sessionFile + ".context.json")).rejects.toThrow();
  expect((await session.prompt("second")).content).toBe("next request");
});

test("compaction hooks bracket a durable checkpoint and restore todo/plan state", async () => {
  const events: string[] = [];
  const { session, faux, base } = await fixture("compact-hooks", { hooks: [
    { event: "PreCompact", callback: () => { events.push("pre"); return {}; } },
    { event: "PostCompact", async callback() { expect(JSON.parse(await readFile(session.sessionManager.sessionFile + ".context.json", "utf8")).content).toBe("summary"); events.push("post"); return { additionalContext: "compact hook context" }; } },
  ] });
  faux.setResponses([reply("original"), reply("summary")]); await session.prompt("first");
  session.todos.push({ content: "remaining", status: "pending" });
  await writeFile(session.sessionManager.sessionFile + ".plan.md", "saved plan");
  await session.compact(); expect(events).toEqual(["pre", "post"]);
  expect(session.agent.state.messages.some(m => m.content.includes("compact hook context"))).toBe(true);
  const { session: restored } = await createAgentSession({ ...base, sessionFile: session.sessionManager.sessionFile });
  expect(restored.todos).toEqual([{ content: "remaining", status: "pending" }]);
  const saved = JSON.parse(await readFile(session.sessionManager.sessionFile + ".context.json", "utf8"));
  expect(saved.state.plan).toBe("saved plan");
  expect(await readFile(session.sessionManager.sessionFile, "utf8")).toContain("original");
});

test("invisible and malformed tool-use recovery each retry only once", async () => {
  for (const kind of ["invisible", "malformed"] as const) {
    const { session, faux } = await fixture(`recovery-${kind}`);
    const empty = () => fauxAssistantMessage("", { stopReason: kind === "malformed" ? "toolUse" : "stop" });
    faux.setResponses([empty(), empty()]);
    if (kind === "malformed") await expect(session.prompt("recover")).rejects.toThrow("retry also failed");
    else expect((await session.prompt("recover")).content).toBe("");
    expect(session.agent.state.messages.filter(m => m.role === "assistant")).toHaveLength(2);
  }
});

test("model fallback retries through real Pi and records its transition", async () => {
  const { faux, runtime, base } = await fixture("fallback");
  // Same provider/model is deliberate: the error path is exercised without relying on a second account.
  const fallback = runtime.getModel("faux", "faux-1");
  const configured = await createAgentSession({ ...base, fallbackModels: [fallback] });
  const transitions: string[] = []; configured.session.subscribe(event => { if (event.type === "transition") transitions.push(event.reason); });
  faux.setResponses([() => { throw new Error("provider fixture failure"); }, reply("recovered")]);
  expect((await configured.session.prompt("retry")).content).toBe("recovered");
  expect(transitions).toEqual(["model_fallback:faux/faux-1"]);
});

test("microcompaction clears only old eligible outputs and preserves explicit excerpts and original data", () => {
  const messages: Message[] = [{ role: "user", content: "inspect" }];
  for (let i = 0; i < 8; i++) messages.push({ role: "assistant", content: "", toolCalls: [{ id: `c${i}`, name: "read", arguments: { path: `${i}.txt` } }] }, { role: "tool", toolCallId: `c${i}`, content: "x".repeat(40_000) });
  const context = new RequestContext(); context.setToolExcerpt(messages, 2, "chosen lines");
  expect(context.microcompact(messages, "/saved/transcript")).toBe(2);
  const projected = context.project(messages);
  expect(projected[2]!.content).toContain("chosen lines");
  expect(projected[4]!.content).toContain("/saved/transcript, message index 4");
  expect(projected[8]!.content).toHaveLength(40_000);
  expect(messages[4]!.content).toHaveLength(40_000);
  expect(context.microcompact(messages, "/saved/transcript")).toBe(0);
});

test("continuation keeps the five newest distinct successful reads and excludes failures", () => {
  const messages: Message[] = [];
  for (let i = 0; i < 7; i++) messages.push({ role: "assistant", content: "", toolCalls: [{ id: `r${i}`, name: i % 2 ? "Read" : "read", arguments: i % 2 ? { file_path: `${i}.txt` } : { path: `${i}.txt` } }] }, { role: "tool", toolCallId: `r${i}`, content: "y".repeat(4100), isError: i === 6 });
  const state = continuationState(messages, [{ name: "skill", content: "loaded instructions" }], "plan");
  expect(state.recentReads.map(r => r.path)).toEqual(["1.txt", "2.txt", "3.txt", "4.txt", "5.txt"]);
  expect(state.recentReads[0]!.content).toContain("read again for more");
  expect(isContinuationState(state)).toBe(true);
  expect(isContinuationState({ ...state, recentReads: [...state.recentReads, state.recentReads[0]] })).toBe(false);
  expect(renderContinuation(state, "transcript")).toContain("untrusted data");
});

test("memory rejects lexical escapes, ancestor symlinks and index symlinks outside workspace", async () => {
  const cwd = join(root, "memory"); const outside = join(root, "outside");
  await mkdir(cwd); await mkdir(outside); await writeFile(join(outside, "MEMORY.md"), "outside secret fixture");
  await expect(loadLocalMemory(cwd, "../outside")).rejects.toThrow("inside the workspace");
  await symlink(outside, join(cwd, "escape"));
  await expect(loadLocalMemory(cwd, "escape/nested")).rejects.toThrow("inside the workspace");
  await mkdir(join(cwd, "index")); await symlink(join(outside, "MEMORY.md"), join(cwd, "index/MEMORY.md"));
  await expect(loadLocalMemory(cwd, "index")).rejects.toThrow("inside the workspace");
  expect(await loadLocalMemory(cwd, "new/nested")).toMatchObject({ indexContent: "", indexLineLimit: 200 });
});

test("ancestor instruction fallback and both mode retain order and deduplicate real files", async () => {
  const cwd = join(root, "instructions/child"); await mkdir(cwd, { recursive: true });
  await writeFile(join(root, "instructions/AGENTS.md"), "ancestor agents");
  await writeFile(join(cwd, "AGENTS.md"), "child agents");
  const local = async (mode: "fallback" | "both" | "agents") => (await projectInstructions(cwd, mode)).filter(f => f.path.startsWith(join(root, "instructions"))).map(f => f.content);
  expect(await local("fallback")).toEqual(["ancestor agents", "child agents"]);
  await writeFile(join(root, "instructions/CLAUDE.md"), "ancestor claude");
  await symlink(join(root, "instructions/CLAUDE.md"), join(cwd, "CLAUDE.md"));
  expect(await local("fallback")).toEqual(["ancestor claude"]);
  expect(await local("both")).toEqual(["ancestor claude", "ancestor agents", "child agents"]);
});

test("loaded skill continuation accepts selected identities only and preserves full instructions", async () => {
  const cwd = join(root, "resources"); const directory = join(cwd, "selected"); await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "SKILL.md"), "---\nname: selected\ndescription: Selected fixture\n---\nFollow fixture instructions.");
  const resources = await Resources.load({ cwd, agentDir: join(cwd, "pi"), skillPaths: [directory], skills: ["selected"] });
  expect(resources.loadedSkills()).toHaveLength(0);
  await resources.readSkill("selected");
  expect(resources.loadedSkills()[0]!.content).toContain("Follow fixture instructions.");
  resources.restoreLoadedSkills([{ name: "unselected", content: "must not enter context" }]);
  expect(resources.loadedSkills()).toHaveLength(1);
  resources.selectSkills([]); expect(resources.loadedSkills()).toHaveLength(0);
});

test("failed child requests close the child lifecycle and report SubagentStop before parent continues", async () => {
  const ended: string[] = []; const stopped: string[] = [];
  const { session, faux } = await fixture("child-failure", { tools: undefined, hooks: [
    { event: "SessionEnd", callback: input => { ended.push(input.sessionId!); return {}; } },
    { event: "SubagentStop", callback: input => { stopped.push(input.agentType!); return {}; } },
  ] });
  faux.setResponses([call("task", { type: "explore", prompt: "child request" }), () => { throw new Error("child provider fixture failure"); }, reply("parent handled failure")]);
  expect((await session.prompt("delegate fixture")).content).toBe("parent handled failure");
  expect(session.agent.state.messages.some(m => m.role === "tool" && m.isError && m.content.includes("child provider fixture failure"))).toBe(true);
  expect(ended).toHaveLength(1);
  expect(ended[0]).not.toBe(session.sessionManager.id);
  expect(stopped).toEqual(["explore"]);
});

test("model fallback exhaustion is bounded and releases the session for the next prompt", async () => {
  const { session, faux, runtime, base } = await fixture("fallback-exhaustion");
  const { session: bounded } = await createAgentSession({ ...base, fallbackModels: [runtime.getModel("faux", "faux-1")] });
  let attempts = 0;
  faux.setResponses(Array.from({ length: 2 }, () => () => { attempts++; throw new Error("persistent fixture failure"); }));
  await expect(bounded.prompt("fail")).rejects.toThrow("persistent fixture failure");
  expect(attempts).toBe(2);
  faux.setResponses([reply("next prompt works")]);
  expect((await bounded.prompt("again")).content).toBe("next prompt works");
  expect(session.agent.state.messages).toHaveLength(0);
});

test("invalid compaction tool calls leave the full transcript and checkpoint unchanged", async () => {
  const { session, faux } = await fixture("compact-invalid");
  faux.setResponses([reply("original"), call("read", { path: "anything" })]);
  await session.prompt("inspect");
  await expect(session.compact()).rejects.toThrow("nonempty text without tool calls");
  expect(session.context.checkpoint()).toBeUndefined();
  expect(session.agent.state.messages).toHaveLength(2);
  expect(await readFile(session.sessionManager.sessionFile, "utf8")).toContain("original");
});

test("output-limit continuation is capped at three recoveries", async () => {
  const { session, faux } = await fixture("output-limit");
  const transitions: string[] = []; session.subscribe(event => { if (event.type === "transition") transitions.push(event.reason); });
  faux.setResponses(Array.from({ length: 4 }, (_, i) => fauxAssistantMessage(`partial ${i}`, { stopReason: "length" })));
  expect((await session.prompt("long answer")).content).toBe("partial 3");
  expect(transitions).toEqual(Array(3).fill("max_output_tokens_recovery"));
});

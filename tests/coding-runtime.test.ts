import { afterAll, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRuntime as PiModelRuntime } from "@earendil-works/pi-coding-agent";
import { fauxProvider, fauxAssistantMessage, fauxToolCall, InMemoryCredentialStore, getCurrentTools, getCurrentSystemPrompt } from "@earendil-works/pi-ai";
import { SandboxManager } from "@anthropic-ai/sandbox-runtime";
import { ModelRuntime } from "../models/model-runtime.ts";
import { createAgentSession, type CreateAgentSessionOptions } from "../agent/agent-session.ts";
import { RequestContext } from "../agent/request-context.ts";

const root = await realpath(await mkdtemp(join(tmpdir(), "coding-runtime-")));
afterAll(async () => { await SandboxManager.reset(); await rm(root, { recursive: true, force: true }); });
async function fixture(name: string, options: Partial<CreateAgentSessionOptions> = {}) {
  const cwd = join(root, name); await mkdir(cwd, { recursive: true });
  const native = await PiModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, refreshOnCreate: false });
  const faux = fauxProvider({ tokensPerSecond: 100_000 }); native.registerNativeProvider(faux.provider);
  const runtime = ModelRuntime.fromPi(native, { agentDir: join(cwd, "pi") });
  const base = { cwd, agentDir: join(cwd, "pi"), modelRuntime: runtime, model: runtime.getModel("faux", "faux-1"), skills: [] };
  const { session } = await createAgentSession({ ...base, ...options });
  return { session, faux, base, cwd };
}
const tool = (name: string, args = {}) => fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });

test.skipIf(process.env.MINI_HARNESS_SANDBOX === "1")("approved write changes a real file; denied shell and unattended writes do not execute", async () => {
  const { session, faux, cwd } = await fixture("approval");
  const approvals: string[] = [];
  session.setInteraction({ async confirm(request) { approvals.push(request.tool); return request.tool === "write"; }, async ask() { return "unused"; } });
  faux.setResponses([tool("write", { path: "a.txt", content: "before" }), tool("bash", { command: "touch forbidden" }), fauxAssistantMessage("done")]);
  await session.prompt("simulated model, real write");
  expect(await readFile(join(cwd, "a.txt"), "utf8")).toBe("before");
  await expect(readFile(join(cwd, "forbidden"))).rejects.toThrow();
  expect(approvals).toEqual(["write", "bash"]);
  expect(session.agent.state.messages.filter(m => m.role === "tool").at(-1)).toMatchObject({ isError: true });
  session.setInteraction(undefined);
  faux.setResponses([tool("write", { path: "a.txt", content: "after" }), fauxAssistantMessage("denied")]);
  await session.prompt("unattended fixture");
  expect(await readFile(join(cwd, "a.txt"), "utf8")).toBe("before");
});

test("plan tools enforce read-only execution, save only their owned plan, and require approval to resume", async () => {
  const { session, faux } = await fixture("plan", { permissionMode: "acceptEdits" });
  let approve = false;
  const approvals: string[] = [];
  session.setInteraction({ async confirm(r) { approvals.push(r.tool); return r.tool === "enter_plan_mode" || approve; }, async ask() { return "answer"; } });
  faux.setResponses([tool("enter_plan_mode"), context => {
    expect(getCurrentTools(context.messages).some(t => ["write", "bash", "edit"].includes(t.name))).toBe(false);
    expect(getCurrentSystemPrompt(context.messages)).toContain("Plan mode is active");
    return tool("write", { path: "blocked", content: "no" });
  }, tool("write_plan", { content: "Inspect, edit, verify." }), tool("exit_plan_mode"), fauxAssistantMessage("waiting")]);
  await session.prompt("plan fixture");
  expect(session.permissions.mode).toBe("plan");
  expect(await readFile(session.sessionManager.sessionFile + ".plan.md", "utf8")).toBe("Inspect, edit, verify.");
  expect(session.agent.state.messages.filter(m => m.role === "tool").filter(m => m.isError)).toHaveLength(2);
  approve = true;
  faux.setResponses([tool("exit_plan_mode"), context => {
    expect(getCurrentTools(context.messages).some(t => t.name === "write")).toBe(true);
    return fauxAssistantMessage("approved");
  }]);
  await session.prompt("approve fixture");
  expect(session.permissions.mode).toBe("acceptEdits");
  expect(approvals).toEqual(["enter_plan_mode", "exit_plan_mode", "exit_plan_mode"]);
});

test("tasks, questions and child agents participate in the actual tool loop", async () => {
  const { session, faux } = await fixture("agents");
  session.setInteraction({ async confirm() { return false; }, async ask(r) { expect(r.question).toBe("Which file?"); return "entry.ts"; } });
  faux.setResponses([
    tool("todo", { todos: [{ content: "Inspect entry", status: "in_progress" }] }),
    tool("ask_user", { question: "Which file?" }),
    tool("task", { type: "explore", prompt: "Find entry points" }),
    context => {
      expect(context.messages.some(m => JSON.stringify(m).includes("Which file?"))).toBe(false);
      expect(getCurrentTools(context.messages).map(t => t.name).sort()).toEqual(["glob", "grep", "ls", "read", "skill"]);
      expect(getCurrentSystemPrompt(context.messages)).toContain("read-only");
      return fauxAssistantMessage("Entry is entry.ts");
    },
    context => {
      expect(JSON.stringify(context.messages)).toContain("Entry is entry.ts");
      return tool("todo", { todos: [{ content: "Inspect entry", status: "completed" }] });
    }, fauxAssistantMessage("done"),
  ]);
  await session.prompt("parent fixture");
  expect(session.todos).toEqual([{ content: "Inspect entry", status: "completed" }]);
  const taskResult = session.agent.state.messages.find(m => m.role === "tool" && m.content.includes('"transcript"'));
  expect(taskResult).toBeDefined();
  expect(await readFile(JSON.parse(taskResult!.content).transcript, "utf8")).toContain("Find entry points");
});

test("compaction reaches Pi without tools, restores its checkpoint, and preserves the full transcript", async () => {
  const { session, faux, base } = await fixture("compact");
  faux.setResponses([fauxAssistantMessage("Original reply"), context => {
    expect(getCurrentTools(context.messages)).toHaveLength(0);
    expect(getCurrentSystemPrompt(context.messages)).toContain("summary");
    return fauxAssistantMessage("The user requested an inspection. No edits yet.");
  }, context => {
    expect(JSON.stringify(context.messages)).not.toContain("Original reply");
    expect(JSON.stringify(context.messages)).toContain("No edits yet.");
    return fauxAssistantMessage("Continued");
  }]);
  await session.prompt("Inspect project");
  await session.compact();
  const restored = await createAgentSession({ ...base, sessionFile: session.sessionManager.sessionFile });
  await restored.session.prompt("Continue");
  expect(await readFile(session.sessionManager.sessionFile, "utf8")).toContain("Original reply");
  const context = new RequestContext();
  expect(() => context.setSummary([{ role: "assistant", content: "", toolCalls: [{ id: "pending", name: "read", arguments: {} }] }], 1, "summary")).toThrow("split");
});

test("automatic compaction retains the current turn and rejects an oversized current turn without looping", async () => {
  const { session, faux } = await fixture("auto-compact", { compactThreshold: 2000 });
  faux.setResponses([fauxAssistantMessage("r".repeat(2500)), fauxAssistantMessage("Earlier inspection completed."), context => {
    expect(JSON.stringify(context.messages)).toContain("Continue current task");
    expect(JSON.stringify(context.messages)).not.toContain("r".repeat(2500));
    return fauxAssistantMessage("continued");
  }]);
  await session.prompt("First task");
  expect((await session.prompt("Continue current task")).content).toBe("continued");
  const checkpoint = session.context.checkpoint();
  expect(checkpoint?.through).toBe(2);
  await expect(session.prompt("x".repeat(3000))).rejects.toThrow("current turn exceeds");
});

test("parent cancellation stops its child, records the task error and allows a subsequent request", async () => {
  const { session, faux } = await fixture("child-cancel");
  let childEntered = false;
  faux.setResponses([tool("task", { type: "plan", prompt: "Investigate cancellation" }), () => {
    childEntered = true;
    session.abort();
    return fauxAssistantMessage("Cancelled child fixture");
  }]);
  await expect(session.prompt("parent task")).rejects.toThrow();
  expect(childEntered).toBe(true);
  expect(session.agent.state.messages.at(-1)).toMatchObject({ role: "tool", isError: true });
  faux.setResponses([fauxAssistantMessage("recovered")]);
  expect((await session.prompt("next task")).content).toBe("recovered");
});

test("cancelled compaction leaves the prior projection and saved transcript intact", async () => {
  const { session, faux } = await fixture("compact-cancel");
  faux.setResponses([fauxAssistantMessage("Original"), () => {
    session.abort(); return fauxAssistantMessage("Partial summary");
  }]);
  await session.prompt("Keep original");
  const previous = session.context.project(session.agent.state.messages);
  await expect(session.compact()).rejects.toThrow();
  expect(session.context.checkpoint()).toBeUndefined();
  expect(session.context.project(session.agent.state.messages)).toEqual(previous);
  await expect(readFile(session.sessionManager.sessionFile + ".context.json")).rejects.toThrow();
});

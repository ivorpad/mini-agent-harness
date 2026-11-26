import { afterAll, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRuntime as PiModelRuntime } from "@earendil-works/pi-coding-agent";
import { fauxProvider, fauxAssistantMessage, fauxToolCall, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { SandboxManager } from "@anthropic-ai/sandbox-runtime";
import { createAgentSession } from "../agent/agent-session.ts";
import { Resources, expandTemplate } from "../agent/resources.ts";
import { runCommand } from "../agent/commands.ts";
import { SessionManager } from "../agent/session-manager.ts";
import { ModelRuntime } from "../models/model-runtime.ts";
import { createWorkspaceTools } from "../tools/workspace-tools.ts";
import { BashTool } from "../tools/bash-tool.ts";
import { loadConfig } from "../harness-config.ts";

const root = await realpath(await mkdtemp(join(tmpdir(), "harness-integration-")));
const hostTest = test.skipIf(process.env.MINI_HARNESS_SANDBOX === "1");
afterAll(async () => { await SandboxManager.reset(); await rm(root, { recursive: true, force: true }); });

async function fixture(name: string) {
  const cwd = join(root, name); await mkdir(cwd, { recursive: true });
  const agentDir = join(cwd, "pi");
  const credentials = new InMemoryCredentialStore();
  const native = await PiModelRuntime.create({ credentials, modelsPath: null, refreshOnCreate: false });
  const faux = fauxProvider({ tokensPerSecond: 100_000 });
  native.registerNativeProvider(faux.provider);
  const runtime = ModelRuntime.fromPi(native, { agentDir });
  return { cwd, agentDir, native, faux, runtime, credentials, model: runtime.getModel("faux", "faux-1") };
}

test("skill discovery, selection, explicit-only invocation and prompt expansion", async () => {
  const cwd = join(root, "resources"), agentDir = join(cwd, "pi");
  for (const [name, extra] of [["automatic", ""], ["manual", "disable-model-invocation: true\n"]]) {
    const dir = join(cwd, ".agents/skills", name!); await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: Fixture ${name} guidance\n${extra}---\nInstructions for ${name}`);
  }
  await mkdir(join(cwd, ".pi/prompts"), { recursive: true });
  await writeFile(join(cwd, ".pi/prompts/test.md"), '---\ndescription: Fixture template\n---\nFirst=$1 All=$ARGUMENTS');
  const resources = await Resources.load({ cwd, agentDir });
  expect(resources.skillCatalog()).toContain("automatic");
  expect(resources.skillCatalog()).not.toContain("Fixture manual guidance");
  await expect(resources.readSkill("manual")).rejects.toThrow("explicit");
  expect(await resources.expandInput("/skill:manual check this")).toContain("Instructions for manual");
  expect(await resources.expandInput('/test "two words" final')).toBe("First=two words All=two words final");
  expect(expandTemplate("$1 $ARGUMENTS", "'$2'")).toBe("$2 $2");
  expect(() => expandTemplate("$1", '"unclosed')).toThrow("Unclosed");
  resources.selectSkills([]);
  await expect(resources.readSkill("automatic")).rejects.toThrow("not selected");
  expect(() => resources.selectSkills(["missing"])).toThrow("Unknown skill");
});

hostTest("workspace tools share the sandbox and reject traversal, symlink escape and ambiguous edits", async () => {
  const cwd = join(root, "files"); await mkdir(cwd);
  const tools = createWorkspaceTools({ root: cwd });
  const execute = (name: string, args: Parameters<BashTool["execute"]>[0]) => tools.find(tool => tool.name === name)!.execute(args);
  await execute("write", { path: "nested/a 'quoted'.ts", content: "alpha\nbeta\n" });
  expect(JSON.parse(await execute("read", { path: "nested/a 'quoted'.ts", offset: 2, limit: 1 })).content).toBe("2: beta");
  await execute("read", { path: "nested/a 'quoted'.ts" });
  await execute("edit", { path: "nested/a 'quoted'.ts", oldText: "beta", newText: "gamma" });
  expect(await readFile(join(cwd, "nested/a 'quoted'.ts"), "utf8")).toContain("gamma");
  expect(JSON.parse(await execute("glob", { pattern: "**/*.ts" })).files).toContain("nested/a 'quoted'.ts");
  expect(JSON.parse(await execute("grep", { pattern: "gamma", output_mode: "content" })).matches[0]).toContain("gamma");
  await execute("write", { path: "twice", content: "same same" });
  await execute("read", { path: "twice" });
  await expect(execute("edit", { path: "twice", oldText: "same", newText: "x" })).rejects.toThrow("more than once");
  await symlink(root, join(cwd, "outside"));
  await symlink(join(root, "not-created"), join(cwd, "dangling"));
  for (const path of ["../escape", "outside/escape", "dangling", ".env", "nested/.env.local"]) {
    await expect(execute("write", { path, content: "forbidden" })).rejects.toThrow();
  }
  expect(await readFile(join(cwd, "twice"), "utf8")).toBe("same same");
});

hostTest("Pi runtime streams a real sandboxed tool cycle and preserves native blocks on replay and restore", async () => {
  const f = await fixture("pi-loop");
  let replayChecked = false;
  f.faux.setResponses([
    fauxAssistantMessage([{ type: "thinking", thinking: "fixture reasoning", thinkingSignature: "fixture-signature" },
      fauxToolCall("write", { path: "result.txt", content: "tool result" }, { id: "write-1" })], { stopReason: "toolUse" }),
    (context) => {
      const previous = context.messages.find(message => message.role === "assistant");
      expect(previous?.content[0]).toMatchObject({ type: "thinking", thinkingSignature: "fixture-signature" });
      expect(context.messages.find(message => message.role === "toolResult")).toMatchObject({ toolCallId: "write-1", toolName: "write", isError: false });
      replayChecked = true;
      return fauxAssistantMessage("Finished");
    },
  ]);
  const { session } = await createAgentSession({ ...f, permissionMode: "bypassPermissions", modelRuntime: f.runtime });
  const events: string[] = []; session.subscribe(event => events.push(event.type));
  expect((await session.prompt("simulation: write a fixture file")).content).toBe("Finished");
  expect(replayChecked).toBe(true);
  expect(events).toContain("toolcall_delta");
  expect(events.indexOf("tool_execution_start")).toBeGreaterThan(events.indexOf("toolcall_end"));
  expect(await readFile(join(f.cwd, "result.txt"), "utf8")).toBe("tool result");
  const restored = await SessionManager.open(f.cwd, session.sessionManager.sessionFile);
  expect(restored.getMessages()).toEqual(session.sessionManager.getMessages());
});

test("tool selection matches prompt and rejects unselected or invalid model calls before execution", async () => {
  const f = await fixture("selection");
  f.faux.setResponses([
    fauxAssistantMessage(fauxToolCall("write", { path: "blocked", content: "no" }), { stopReason: "toolUse" }),
    fauxAssistantMessage("done"),
  ]);
  const { session } = await createAgentSession({ ...f, permissionMode: "bypassPermissions", modelRuntime: f.runtime, selectedTools: ["read"] });
  expect(session.agent.state.systemPrompt).toContain("- read:");
  expect(session.agent.state.systemPrompt).not.toContain("- write:");
  await session.prompt("simulation");
  const result = session.sessionManager.getMessages().find(message => message.role === "tool");
  expect(result).toMatchObject({ isError: true });
  expect(result?.content).toContain("Unknown tool: write");
  await expect(session.selectTools(["invented"])).rejects.toThrow();
  expect(session.agent.options.tools?.map(tool => tool.name)).toEqual(["read"]);
  await runCommand("/tools none", session);
  expect(session.agent.options.tools).toEqual([]);
  expect(await runCommand("/model faux/faux-1", session)).toContain("faux/faux-1");
  expect(await runCommand("/system", session)).toBe(session.agent.state.systemPrompt);
  expect(await runCommand("/help", session)).toContain("/login");
  expect(await runCommand("/help", session)).toContain("/plan");
});

test("model loop has a round bound and completes pending tool results on cancellation", async () => {
  const f = await fixture("limits");
  f.faux.setResponses([fauxAssistantMessage(fauxToolCall("no-such-tool", {}), { stopReason: "toolUse" })]);
  const { session } = await createAgentSession({ ...f, permissionMode: "bypassPermissions", modelRuntime: f.runtime, maxRounds: 1 });
  await expect(session.prompt("simulation")).rejects.toThrow("Stopped after 1");
  expect(session.sessionManager.getMessages().at(-1)?.role).toBe("tool");
  f.faux.setResponses([fauxAssistantMessage([fauxToolCall("first", {}), fauxToolCall("second", {})], { stopReason: "toolUse" })]);
  session.subscribe(event => { if (event.type === "tool_execution_start") session.abort(); });
  await expect(session.prompt("cancelled simulation")).rejects.toThrow("cancelled");
  const results = session.sessionManager.getMessages().slice(-2);
  expect(results.every(message => message.role === "tool" && message.isError)).toBe(true);
});

test("invalid arguments from a selected tool never reach its executor", async () => {
  const f = await fixture("validation");
  let executions = 0;
  f.faux.setResponses([
    fauxAssistantMessage(fauxToolCall("checked", { count: "not a number", extra: true }), { stopReason: "toolUse" }),
    fauxAssistantMessage("validation handled"),
    fauxAssistantMessage({ ...fauxToolCall("checked", {}), argumentsError: "Malformed JSON fixture" }, { stopReason: "toolUse" }),
    fauxAssistantMessage("malformed arguments handled"),
  ]);
  const { session } = await createAgentSession({ ...f, permissionMode: "bypassPermissions", modelRuntime: f.runtime, tools: [{
    name: "checked", description: "Fixture validation boundary", parameters: {
      type: "object", properties: { count: { type: "integer", minimum: 1 } }, additionalProperties: false,
    }, async execute() { executions++; return "should not execute"; },
  }] });
  await session.prompt("invalid argument simulation");
  expect(executions).toBe(0);
  expect(session.sessionManager.getMessages().find(message => message.role === "tool")).toMatchObject({ isError: true });
  await session.prompt("malformed JSON simulation");
  expect(executions).toBe(0);
  expect(session.sessionManager.getMessages().findLast(message => message.role === "tool")?.content).toContain("Malformed JSON fixture");
});

hostTest("Bash cancellation kills descendants and inherited model credentials are not passed to tools", async () => {
  const cwd = join(root, "cancellation"); await mkdir(cwd);
  const previous = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "fixture-do-not-inherit";
  try {
    const bash = new BashTool({ root: cwd });
    const result = JSON.parse(await bash.execute({ command: 'printf "%s" "${OPENAI_API_KEY-unset}"' }));
    expect(result.stdout).toBe("unset");
    const controller = new AbortController();
    const execution = bash.execute({ command: "sleep 1; printf leaked > late.txt" }, { signal: controller.signal });
    setTimeout(() => controller.abort(new Error("fixture cancellation")), 30);
    await expect(execution).rejects.toThrow("fixture cancellation");
    await Bun.sleep(1100);
    expect(await Bun.file(join(cwd, "late.txt")).exists()).toBe(false);
  } finally {
    if (previous === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previous;
  }
});

test("configuration rejects unknown settings and malformed selections", async () => {
  const cwd = join(root, "config"); await mkdir(cwd);
  await writeFile(join(cwd, ".harness.json"), JSON.stringify({ tools: [], thinkingLevel: "low" }));
  expect(await loadConfig(cwd)).toEqual({ tools: [], thinkingLevel: "low" });
  await writeFile(join(cwd, ".harness.json"), '{"toolz":[]}');
  await expect(loadConfig(cwd)).rejects.toThrow("Unknown");
});

test("Pi owns login persistence, concurrent OAuth refresh, metadata listing and logout", async () => {
  const f = await fixture("auth");
  let refreshes = 0, prompts = 0;
  f.native.registerNativeProvider({ ...f.faux.provider, auth: { oauth: {
    name: "Fixture login",
    async login(interaction, options) {
      prompts++;
      const id = options?.getDeviceId?.();
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
      expect(options?.getDeviceId?.()).toBe(id);
      expect(await readFile(join(f.agentDir, "mini-harness-device-id"), "utf8")).toBe(id + "\n");
      expect(await interaction.prompt({ type: "manual_code", message: "Fixture code" })).toBe("fixture-code");
      return { type: "oauth", access: "fixture-access", refresh: "fixture-refresh", expires: Date.now() + 3600_000 };
    },
    async refresh(credential) {
      refreshes++;
      await Bun.sleep(10);
      return { ...credential, access: "fixture-rotated", refresh: "fixture-rotated-refresh", expires: Date.now() + 3600_000 };
    },
    async toAuth(credential) { return { apiKey: credential.access }; },
  } } });
  const { session } = await createAgentSession({ ...f, permissionMode: "bypassPermissions", modelRuntime: f.runtime });
  await runCommand("/login faux oauth", session, { async prompt() { return "fixture-code"; }, notify() {} });
  expect(prompts).toBe(1);
  expect(await f.runtime.authStatus()).toEqual([{ providerId: "faux", type: "oauth" }]);
  await f.credentials.modify("faux", async current => current?.type === "oauth" ? { ...current, expires: 0 } : current);
  await Promise.all([f.native.getAuth("faux"), f.native.getAuth("faux")]);
  expect(refreshes).toBe(1);
  expect((await f.credentials.read("faux"))?.type).toBe("oauth");
  expect(await runCommand("/auth", session)).toBe("faux: oauth");
  await runCommand("/logout faux", session);
  expect(await f.credentials.read("faux")).toBeUndefined();
});

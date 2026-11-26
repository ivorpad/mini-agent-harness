import { afterAll, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ModelRuntime as PiModelRuntime } from "@earendil-works/pi-coding-agent";
import { fauxProvider, fauxAssistantMessage, fauxToolCall, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { ModelRuntime } from "../models/model-runtime.ts";
import { createAgentSession } from "../agent/agent-session.ts";
import { loadConfig, type HarnessConfig } from "../harness-config.ts";

const root = await mkdtemp(join(tmpdir(), "runtime-config-"));
afterAll(() => rm(root, { recursive: true, force: true }));
const fixture = resolve(import.meta.dir, "fixtures/mcp-server.ts");
const gone = (pid: number) => { try { process.kill(pid, 0); return false; } catch { return true; } };

test("configuration validates hooks, MCP, permission rules and explicit prompt branches", async () => {
  const config: HarnessConfig = { hooks: [{ event: "PreToolUse", command: "exit 0", timeoutMs: 1000 }],
    mcpServers: { fixture: { command: "bun", args: ["fixture.ts"], env: { EXPLICIT: "fixture" } } },
    permissionRules: [{ tool: "bash", behavior: "deny", arguments: { command: "rm *" } }],
    promptProfile: "tagged", promptGates: { communication: "detailed", autonomy: true },
    outputStyle: { name: "study", prompt: "Explain briefly", keepCodingInstructions: true },
    memoryDirectory: ".harness/memory", instructionMode: "both", fallbackModels: ["faux/faux-1"], sessionFile: ".sessions/fixture.jsonl" };
  await writeFile(join(root, ".harness.json"), JSON.stringify(config));
  expect(await loadConfig(root)).toEqual(config);
  for (const invalid of [
    { hooks: [{ event: "Unknown", command: "exit 0" }] }, { hooks: [{ event: "Stop", command: "", timeoutMs: -1 }] },
    { mcpServers: { bad: { command: "bun", env: { SECRET: 12 } } } }, { permissionRules: [{ tool: "*", behavior: "skip" }] },
    { promptGates: { autonomy: "true" } }, { promptGates: { inferredPrivateGate: true } },
    { outputStyle: { name: "x", prompt: 1 } }, { instructionMode: "anything" }, { fallbackModels: [1] },
  ]) {
    await writeFile(join(root, ".harness.json"), JSON.stringify(invalid));
    await expect(loadConfig(root)).rejects.toThrow();
  }
});

async function runtime() {
  const pi = await PiModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, refreshOnCreate: false });
  const faux = fauxProvider({ tokensPerSecond: 100_000 }); pi.registerNativeProvider(faux.provider);
  const modelRuntime = ModelRuntime.fromPi(pi);
  return { faux, modelRuntime, model: modelRuntime.getModel("faux", "faux-1") };
}

test("the session advertises, approves and executes a discovered MCP tool through Pi, then reaps its server", async () => {
  const cwd = join(root, "mcp-loop"); await mkdir(cwd);
  const pidFile = join(cwd, "server.pid");
  const r = await runtime();
  const { session } = await createAgentSession({ cwd, ...r, agentDir: join(cwd, "pi"), tools: [], skills: [],
    mcpServers: { fixture: { command: process.execPath, args: [fixture, "normal", pidFile], timeoutMs: 1000 } } });
  const echo = session.toolCatalog.find(tool => tool.aliases?.includes("fixture/echo"))!;
  expect(echo).toBeDefined();
  const approved: string[] = [];
  session.setInteraction({ async confirm(request) { approved.push(request.tool); return true; }, async ask() { return "unused"; } });
  r.faux.setResponses([fauxAssistantMessage(fauxToolCall(echo.name, { text: "mcp loop fixture" }), { stopReason: "toolUse" }), context => {
    expect(JSON.stringify(context.messages)).toContain("mcp loop fixture"); return fauxAssistantMessage("done");
  }]);
  try {
    expect((await session.prompt("fixture coding task")).content).toBe("done");
    expect(approved).toEqual([echo.name]);
    expect(session.agent.state.messages.find(message => message.role === "tool")).toMatchObject({ isError: false });
  } finally { await session.close(); }
  expect(gone(Number(await readFile(pidFile, "utf8")))).toBe(true);
});

test("a session setup failure reaps already connected MCP servers", async () => {
  const cwd = join(root, "mcp-failed"); await mkdir(cwd);
  const pidFile = join(cwd, "server.pid");
  const r = await runtime();
  await expect(createAgentSession({ cwd, ...r, agentDir: join(cwd, "pi"), skills: [], selectedTools: ["missing"],
    mcpServers: { fixture: { command: process.execPath, args: [fixture, "normal", pidFile], timeoutMs: 1000 } } })).rejects.toThrow("Unknown tool");
  expect(gone(Number(await readFile(pidFile, "utf8")))).toBe(true);
});

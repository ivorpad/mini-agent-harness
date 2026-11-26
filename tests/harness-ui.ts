import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createTestRenderer } from "@opentui/core/testing";
import { ModelRuntime as PiModelRuntime } from "@earendil-works/pi-coding-agent";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { ModelRuntime } from "../models/model-runtime.ts";
import { createAgentSession } from "../agent/agent-session.ts";
import { HarnessUI } from "../ui/harness-ui.ts";

const cwd = await mkdtemp(join(tmpdir(), "harness-ui-"));
await mkdir(join(cwd, ".agents/skills/example"), { recursive: true });
await writeFile(join(cwd, ".agents/skills/example/SKILL.md"), "---\nname: example\ndescription: Example skill instructions\n---\nUse fixture guidance.");
const native = await PiModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, refreshOnCreate: false });
const runtime = ModelRuntime.fromPi(native, { agentDir: join(cwd, "pi") });
const { session } = await createAgentSession({ cwd, agentDir: join(cwd, "pi"), modelRuntime: runtime,
  model: runtime.getModel("openai", "gpt-6.1-sol"), skills: ["example"] });
const test = await createTestRenderer({ width: 105, height: 32 });
const urls: string[] = [];
const ui = new HarnessUI(test.renderer, session, url => { urls.push(url); });
async function frame() { await test.renderOnce(); return test.captureCharFrame(); }
async function type(value: string) { await test.mockInput.typeText(value); await test.renderOnce(); }
async function enter() { test.mockInput.pressEnter(); await test.flush(); }
async function escape() { test.mockInput.pressEscape(); await Bun.sleep(40); await test.flush(); }
async function command(value: string) { ui.input.value = ""; await type(value); await enter(); }
async function waitFor(predicate: () => boolean) {
  await test.waitFor(async () => { await Bun.sleep(10); return predicate(); }, { maxPasses: 500 });
}
try {
  assert.match(await frame(), /Mini Harness/);
  await type("/");
  assert.match(await frame(), /Commands/);
  assert.match(await frame(), /\/login\s+Sign in/);
  test.mockInput.pressArrow("down"); await test.renderOnce();
  assert.match(test.captureCharFrame(), /❯ \/model/);
  await escape(); assert.doesNotMatch(await frame(), /↑↓ navigate/);
  ui.input.value = ""; await type("/skill:ex"); test.mockInput.pressTab(); await test.flush();
  assert.equal(ui.input.value, "/skill:example ");
  ui.input.value = ""; await type("/exa"); test.mockInput.pressTab(); await test.flush();
  assert.equal(ui.input.value, "/example ");
  assert.match(await session.resources!.expandInput("/example sample task"), /Use fixture guidance\.[\s\S]*sample task/);
  await command("/tools"); assert.match(await frame(), /Tools available/);
  assert.match(test.captureCharFrame(), /\[x\] bash/);
  test.mockInput.pressArrow("down"); await enter(); assert.match(await frame(), /\[ \] bash/);
  assert(session.agent.options.tools?.some(tool => tool.name === "bash"), "Toggles are drafts until applied");
  test.mockInput.pressKey("s", { ctrl: true });
  await waitFor(() => !session.agent.options.tools?.some(tool => tool.name === "bash") && !test.captureCharFrame().includes("Tools available"));
  await command("/skills"); await type("example"); await enter(); test.mockInput.pressKey("s", { ctrl: true });
  await waitFor(() => session.resources!.enabledSkills().length === 0 && !test.captureCharFrame().includes("Skills available"));
  ui.input.value = ""; await type("/skill:ex"); assert.doesNotMatch(await frame(), /Example skill instructions/);
  await command("/skills"); await type("example"); await enter(); test.mockInput.pressKey("s", { ctrl: true });
  await waitFor(() => session.resources!.enabledSkills().some(skill => skill.name === "example") && !test.captureCharFrame().includes("Skills available"));
  await command("/model"); assert.match(await frame(), /Select a model/);
  await type("openai/gpt-6.1-sol"); await enter();
  await test.waitForFrame(frame => !frame.includes("Select a model"));
  assert.equal(session.agent.state.model.modelName, "gpt-6.1-sol");
  await command("/permissions"); assert.match(await frame(), /Permissions/);
  await type("plan"); await enter();
  await waitFor(() => session.permissions.mode === "plan");
  assert(!session.agent.options.tools?.some(tool => tool.name === "write" || tool.name === "bash"));
  await command("/permissions default");
  assert.equal(session.permissions.mode, "default");
  let received = "";
  runtime.login = async (_provider, _type, interaction) => {
    received = await interaction.prompt({ type: "secret", message: "Fixture API key" });
  };
  await command("/login"); assert.match(await frame(), /Sign in with Pi/);
  await type("openai"); await enter(); assert.match(await frame(), /Sign in to/);
  await type("api_key"); await enter(); assert.match(await frame(), /Fixture API key/);
  await test.mockInput.pasteBracketedText("fixture-secret");
  assert.doesNotMatch(await frame(), /fixture-secret/);
  assert.match(test.captureCharFrame(), /••/);
  await enter(); await test.waitFor(() => received === "fixture-secret");
  await test.waitForFrame(frame => frame.includes("Select a model"));
  assert(!JSON.stringify(session.sessionManager.getMessages()).includes("fixture-secret"));
  await escape();
  runtime.login = async (_provider, _type, interaction) => {
    interaction.notify({ type: "auth_url", url: "https://example.invalid/authorize", instructions: "Browser fixture" });
    received = await interaction.prompt({ type: "manual_code", message: "Paste callback code" });
  };
  await command("/login openai oauth");
  assert.match(await frame(), /Paste callback code/);
  assert.deepEqual(urls, ["https://example.invalid/authorize"]);
  await type("callback-fixture"); await enter(); await test.waitFor(() => received === "callback-fixture");
  await test.waitForFrame(frame => frame.includes("Select a model")); await escape();
  runtime.login = async (_provider, _type, interaction) => {
    await interaction.prompt({ type: "secret", message: "Cancel fixture" });
  };
  await command("/login openai api_key"); await type("cancelled-secret"); await escape();
  await test.waitForFrame(frame => !frame.includes("Cancel fixture"));
  runtime.login = async (_provider, _type, interaction) => {
    received = await interaction.prompt({ type: "select", message: "Choose a fixture account", options: [
      { id: "first", label: "First account" }, { id: "second", label: "Second account" },
    ] });
    throw new Error("Fixture login rejection");
  };
  await command("/login openai oauth");
  test.mockInput.pressArrow("down"); await enter();
  await test.waitForFrame(frame => frame.includes("Fixture login rejection"));
  assert.equal(received, "second");
  assert.doesNotMatch(await frame(), /Select a model/);
  await type("/"); assert.match(await frame(), /Commands/);
  test.resize(60, 18); assert.match(await frame(), /\/login/);
  assert.match(test.captureCharFrame(), /❯\s+\/\s/);
  await escape(); ui.input.value = "draft task";
  test.mockInput.pressKey("k", { ctrl: true }); await test.flush();
  assert.match(await frame(), /Next request context/);
  await escape(); assert.equal(ui.input.value, "draft task");
  test.resize(105, 32);
  ui.input.value = "";
  const signal = new AbortController();
  const permission = session.permissions.interaction!.confirm({ tool: "write", arguments: { path: "example.ts", content: "line\n".repeat(100) }, signal: signal.signal });
  assert.match(await frame(), /Allow write/);
  assert.match(test.captureCharFrame(), /Allow once/);
  await enter(); assert.equal(await permission, true);
  const denied = session.permissions.interaction!.confirm({ tool: "bash", arguments: { command: "fixture" }, signal: signal.signal });
  await frame(); test.mockInput.pressArrow("down"); await enter(); assert.equal(await denied, false);
  const answer = session.permissions.interaction!.ask({ question: "Which file?", options: [], signal: signal.signal });
  assert.match(await frame(), /Which file/);
  await type("entry.ts"); await enter(); assert.equal(await answer, "entry.ts");
  const cancelled = session.permissions.interaction!.ask({ question: "Cancel question", options: [], signal: signal.signal }).catch(error => error);
  await frame(); await escape(); assert.match(String(await cancelled), /cancelled/);
  assert.doesNotMatch(await frame(), /Cancel question/);
  console.log("Passed: slash completion, skills, tools, model selection, Pi login callbacks, approval/denial, scrollable request details, free-text answers, cancellation and context focus");

} finally { ui.dispose(); await test.dispose(); await rm(cwd, { recursive: true, force: true }); }

import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ModelRuntime as PiModelRuntime } from "@earendil-works/pi-coding-agent";
import { fauxProvider, fauxAssistantMessage, fauxToolCall, InMemoryCredentialStore, getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai";
import { ModelRuntime } from "../models/model-runtime.ts";
import { createAgentSession } from "../agent/agent-session.ts";
import { runCommand } from "../agent/commands.ts";
import { extractedPrompts, promptArchivePath, promptManifest, renderExtractedPrompt } from "../agent/extracted-prompts.ts";
import { reconstructedSystemSections } from "../agent/prompt-reconstruction.ts";

const cwd = await mkdtemp(join(tmpdir(), "extracted-prompts-"));
afterAll(() => rm(cwd, { recursive: true, force: true }));

test("the complete reviewed extraction and readable sources retain their digests and coordinates", async () => {
  expect(extractedPrompts.records.length).toBe(692);
  expect(extractedPrompts.definitions.length).toBe(268);
  expect(extractedPrompts.records.reduce((sum, record) => sum + record.text.length, 0)).toBe(398499);
  expect(extractedPrompts.summary.artifact_sha256).toBe("1f04c69e1c24e4d0a716a863af0aad8fc64d49a499334c29701f073700276b99");
  const byId = new Map(extractedPrompts.records.map(record => [record.id, record]));
  for (const definition of extractedPrompts.definitions)
    for (const id of definition.record_ids) expect(byId.has(id)).toBe(true);
  for (const source of promptManifest.sources) {
    const bytes = await readFile(join(promptArchivePath, source.file));
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(source.sha256);
  }
});

test("all 692 fragments render with explicit opaque bindings without evaluating expressions", () => {
  for (const record of extractedPrompts.records) {
    const bindings = Object.fromEntries(record.expressions.map(expression => [expression, `literal-value:${expression}:\${doNotEvaluate()}`]));
    expect(typeof renderExtractedPrompt(record.id, bindings)).toBe("string");
    if (!record.expressions.length) expect(renderExtractedPrompt(record.id)).toBe(record.text);
    else expect(() => renderExtractedPrompt(record.id)).toThrow("Unresolved expression");
  }
  expect(() => renderExtractedPrompt("prompt_missing")).toThrow("Unknown extracted prompt");
  const id = "prompt_ce072f616544041f338c8cc4";
  expect(renderExtractedPrompt(id, { h: "${y}", y: "read" })).toBe("Prefer dedicated tools over ${y} when one fits (read) — reserve ${y} for shell-only operations.");
});

async function fixture(name: string) {
  const native = await PiModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, refreshOnCreate: false });
  const faux = fauxProvider({ tokensPerSecond: 100_000 }); native.registerNativeProvider(faux.provider);
  const runtime = ModelRuntime.fromPi(native);
  const { session } = await createAgentSession({ cwd: join(cwd, name), agentDir: join(cwd, "pi"), modelRuntime: runtime,
    model: runtime.getModel("faux", "faux-1"), skills: [] });
  return { session, faux };
}

test("normal requests use extracted sections with explicit bindings and current tool facts", async () => {
  const { session, faux } = await fixture("normal");
  await session.selectTools(["read"]);
  faux.setResponses([context => {
    const systemPrompt = getCurrentSystemPrompt(context.messages);
    for (const section of reconstructedSystemSections(["read"]))
      expect(systemPrompt).toContain(renderExtractedPrompt(section.id, section.bindings));
    expect(systemPrompt).toContain("# Runtime");
    expect(systemPrompt).toContain("- read:");
    expect(systemPrompt).not.toContain("- write:");
    expect(systemPrompt).not.toContain("${r?");
    return fauxAssistantMessage("source-backed reply");
  }]);
  expect((await session.prompt("fixture normal request")).content).toBe("source-backed reply");
});

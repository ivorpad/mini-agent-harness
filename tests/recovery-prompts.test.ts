import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { recoveryPrompts } from "../agent/recovery-prompts.ts";

const root = resolve(import.meta.dir, "../reconstruction/claude-code-2.1.301");
const evidence = JSON.parse(await readFile(resolve(root, "evidence/recovery-constants.json"), "utf8"));
const manifest = JSON.parse(await readFile(resolve(root, "manifest.json"), "utf8"));
const keys: Record<string, keyof typeof recoveryPrompts> = {
  cdn: "invalidToolCall", udn: "invisibleResponse", hht: "outputLimit", yht: "thinkingLimit",
  "Z$t": "interruptedStream", eUt: "interruptedStreamReplace",
};

test("six local recovery nudges equal parsed original constants with verified source ranges", async () => {
  expect(evidence.constants).toHaveLength(6);
  for (const constant of evidence.constants) {
    const selection = manifest.additionalSelections.find((entry: any) => entry.id === constant.sourceSelectionId);
    expect(selection).toBeDefined();
    expect(selection.importTrace[0]).toMatchObject({ module: "chunk-69x01yat.js", importsFrom: "chunk-b39hwker.js" });
    const source = await readFile(resolve(root, selection.source), "utf8");
    const file = manifest.sourceFiles.find((entry: any) => entry.path === selection.source);
    expect(createHash("sha256").update(source).digest("hex")).toBe(file.sha256);
    const statement = source.split("\n").filter((line: string) => !line.startsWith("//")).join("\n").trim();
    const match = statement.match(/^(?:var|let|const)\s+([\w$]+)=(.*);$/s);
    expect(match).not.toBeNull();
    expect(match![1]).toBe(constant.name);
    // Whitelist JSON-compatible quoted strings separated only by '+'. No eval,
    // Function constructor, imports, identifier resolution or captured calls.
    const rhs = match![2]!;
    expect(/^(?:"(?:[^"\\]|\\.)*")(?:\s*\+\s*"(?:[^"\\]|\\.)*")*$/.test(rhs)).toBe(true);
    const text = [...rhs.matchAll(/"(?:[^"\\]|\\.)*"/g)].map(token => JSON.parse(token[0])).join("");
    expect(text).toBe(constant.text);
    expect(String(recoveryPrompts[keys[constant.name]!])).toBe(text);
    expect(constant.origin).toEqual(selection.origin);
    expect(constant.origin.binaryFileEnd).toBeGreaterThan(constant.origin.binaryFileStart);
  }
});

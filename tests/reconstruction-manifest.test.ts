import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "../reconstruction/claude-code-2.1.301");
const json = async (file: string) => JSON.parse(await readFile(join(root, file), "utf8"));
const sha = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const manifest = await json("manifest.json");
const mapping = await json("mapping.json");
const catalog = await json("evidence/prompt-catalog.json");
const original = await json("evidence/readable-manifest.json");

test("every recovered readable file and provenance input is preserved as exact inert evidence", async () => {
  expect(manifest.artifactSha256).toBe("1f04c69e1c24e4d0a716a863af0aad8fc64d49a499334c29701f073700276b99");
  const expected = [
    ...original.core.map((entry: any) => `sources/${entry.file}.txt`),
    ...original.promptDefinitions.map((entry: any) => `sources/${entry.relative}.txt`),
    ...manifest.additionalSelections.map((entry: any) => entry.source),
  ].sort();
  expect(manifest.sourceFiles.map((entry: any) => entry.path).sort()).toEqual(expected);
  expect(manifest.sourceFiles.filter((entry: any) => entry.kind !== "additional-original")).toHaveLength(263);
  expect(manifest.additionalSelections).toHaveLength(23);
  for (const entry of [...manifest.sourceFiles, ...manifest.metadata]) {
    const bytes = await readFile(join(root, entry.path));
    expect(sha(bytes)).toBe(entry.sha256);
    expect(bytes.length).toBe(entry.bytes);
    if (entry.path.startsWith("sources/")) expect(entry.path.endsWith(".js.txt")).toBe(true);
  }
  const actual = (await readdir(join(root, "sources"), { recursive: true }))
    .filter(name => name.endsWith(".txt")).map(name => `sources/${name}`).sort();
  expect(actual).toEqual(expected);
  expect(sha(await readFile(join(root, "evidence/prompt-catalog.json"))))
    .toBe(sha(await readFile(resolve(import.meta.dir, "../prompts/claude-code-2.1.301/catalog.json"))));
});

test("all recovered function nodes retain bounded locations, ancestry and explicit implementation status", async () => {
  const nodes = new Map<string, any>(manifest.functionNodes.map((node: any) => [node.id, node]));
  const statuses = new Map<string, any>(mapping.functions.map((entry: any) => [entry.functionId, entry]));
  expect(manifest.functionNodes.filter((node: any) => !node.source.includes("/additional/"))).toHaveLength(357);
  expect(nodes.size).toBeGreaterThan(357);
  expect(statuses.size).toBe(nodes.size);
  expect(manifest.coreSelections).toHaveLength(17);
  const selections = new Set([...manifest.coreSelections, ...manifest.definitions, ...manifest.additionalSelections].map((entry: any) => entry.id));
  for (const [id, node] of nodes) {
    const text = await readFile(join(root, node.source), "utf8");
    expect(node.readableUtf16Start).toBeGreaterThanOrEqual(0);
    expect(node.readableUtf16End).toBeGreaterThan(node.readableUtf16Start);
    expect(node.readableUtf16End).toBeLessThanOrEqual(text.length);
    expect(id).toBe(`function_${sha(`${node.source.slice("sources/".length, -".txt".length)}:${node.readableUtf16Start}:${node.readableUtf16End}`).slice(0, 24)}`);
    expect(node.sourceSha256).toBe(sha(text));
    for (const selection of node.originSelectionIds) expect(selections.has(selection)).toBe(true);
    if (node.parentFunctionId) {
      const parent = nodes.get(node.parentFunctionId);
      expect(parent).toBeDefined();
      expect(parent.source).toBe(node.source);
      expect(parent.readableUtf16Start).toBeLessThan(node.readableUtf16Start);
      expect(parent.readableUtf16End).toBeGreaterThanOrEqual(node.readableUtf16End);
      expect(node.originSelectionIds).toEqual(parent.originSelectionIds);
    }
    const status = statuses.get(id);
    expect(status).toBeDefined();
    expect(["implemented", "partial", "unresolved"]).toContain(status.status);
    expect(status.preserved).toBe(true);
    // No reviewed full-parity evidence exists yet. Preservation cannot promote status.
    expect(status.status).not.toBe("implemented");
    if (node.parentFunctionId) expect(status.status).toBe("unresolved");
  }
});

test("additional original selections retain exact raw-declaration digests and byte/UTF-16 lengths", async () => {
  const bun = await json("evidence/bun-module-manifest.json");
  expect(manifest.additionalMissing).toEqual([]);
  expect(mapping.additionalUnits).toHaveLength(manifest.additionalSelections.length);
  for (const selection of manifest.additionalSelections) {
    const source = await readFile(join(root, selection.source), "utf8");
    const code = source.split("\n").slice(2).join("\n").replace(/\n$/, "");
    const raw = selection.nodeType === "VariableDeclarator"
      ? code.replace(/^(?:var|let|const) /, "").replace(/;$/, "") : code;
    expect(sha(raw)).toBe(selection.origin.rawSourceSha256);
    expect(raw.length).toBe(selection.origin.utf16End - selection.origin.utf16Start);
    expect(Buffer.byteLength(raw)).toBe(selection.origin.binaryFileEnd - selection.origin.binaryFileStart);
    const module = bun.modules.find((entry: any) => entry.name.endsWith("/" + selection.origin.module));
    expect(module.sha256).toBe(selection.origin.moduleSha256);
    expect(selection.origin.binaryFileStart).toBeGreaterThanOrEqual(module.ranges.contents.file_offset);
    expect(selection.origin.binaryFileEnd).toBeLessThanOrEqual(module.ranges.contents.file_offset + module.ranges.contents.length);
  }
});

test("all 692 prompt records map to original coordinates, gates, definitions and honest runtime references", () => {
  const records = new Map<string, any>(catalog.records.map((record: any) => [record.id, record]));
  expect(mapping.prompts).toHaveLength(692);
  expect(new Set(mapping.prompts.map((record: any) => record.id)).size).toBe(records.size);
  for (const entry of mapping.prompts) {
    const record = records.get(entry.id);
    expect(record).toBeDefined();
    expect(entry.source).toEqual({ module: record.module, moduleSha256: record.module_sha256,
      rawLiteralSha256: record.raw_literal_sha256, utf16Start: record.utf16_start, utf16End: record.utf16_end,
      binaryFileStart: record.binary_file_start, binaryFileEnd: record.binary_file_end });
    expect(entry.gates).toEqual(record.gates);
    expect(entry.expressions).toEqual(record.expressions);
    expect(entry.readableDefinitionIds.length).toBeGreaterThan(0);
    for (const id of entry.readableDefinitionIds) {
      const selection = manifest.definitions.find((definition: any) => definition.id === id);
      expect(selection.origin.module).toBe(record.module);
      expect(selection.origin.utf16Start).toBeLessThanOrEqual(record.utf16_start);
      expect(selection.origin.utf16End).toBeGreaterThanOrEqual(record.utf16_end);
    }
    expect(entry.catalogDefinitionIndexes).toEqual(catalog.definitions.flatMap((definition: any, index: number) =>
      definition.record_ids.includes(entry.id) ? [index] : []));
    expect(entry.status).toBe(entry.runtimeReferences.length ? "partial" : "unresolved");
  }
});

test("runtime mappings pin the actual inspected code and dependencies remain source-scoped unknowns", async () => {
  for (const entry of mapping.runtimeSnapshot) {
    const bytes = await readFile(resolve(import.meta.dir, "..", entry.file));
    expect(sha(bytes)).toBe(entry.sha256);
  }
  for (const prompt of mapping.prompts) for (const reference of prompt.runtimeReferences) {
    const text = await readFile(resolve(import.meta.dir, "..", reference.file), "utf8");
    expect(text.split("\n")[reference.line - 1]).toContain(reference.kind === "owner-lookup" ? reference.owner : prompt.id);
  }
  const dependencies = await json("dependencies.json");
  expect(dependencies.sources).toHaveLength(manifest.sourceFiles.length);
  for (const source of dependencies.sources) {
    expect(manifest.sourceFiles.some((entry: any) => entry.path === source.source)).toBe(true);
    for (const reference of source.unboundReferences) {
      expect(["omitted-binding", "host-or-language-global"]).toContain(reference.classification);
      expect(reference.references.length).toBeGreaterThan(0);
    }
  }
});

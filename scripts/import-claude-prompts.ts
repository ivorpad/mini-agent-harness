import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";

// Copies static evidence only. Captured JavaScript is never imported or evaluated.
const archive = resolve(process.argv[2] ?? "");
if (!process.argv[2]) throw new Error("Usage: bun scripts/import-claude-prompts.ts <study archive directory>");
const destination = resolve(import.meta.dir, "../prompts/claude-code-2.1.301");
const raw = await readFile(join(archive, "extracted-prompts.json"));
const catalog = JSON.parse(raw.toString());
if (catalog.records.length !== 692 || catalog.definitions.length !== 268)
  throw new Error("Expected the reviewed 2.1.301 extraction: 692 fragments and 268 definitions");
const readable = JSON.parse(await readFile(join(archive, "readable-functions/manifest.json"), "utf8"));
const sources: { file: string; sha256: string; module?: string; owner?: string }[] = [];
const hash = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
await mkdir(join(destination, "sources"), { recursive: true });
for (const definition of readable.promptDefinitions) {
  if (!/^prompts\/definition_\d+_[\w$]+\.js$/.test(definition.relative)) throw new Error("Unexpected source path");
  const source = await readFile(join(archive, "readable-functions", definition.relative));
  const file = `sources/${definition.relative.split("/").at(-1)}.txt`;
  await writeFile(join(destination, file), source);
  sources.push({ file, sha256: hash(source), module: definition.module, owner: definition.owner });
}
const assembly = await readFile(join(archive, "readable-functions/prompt-assembly.js"));
await writeFile(join(destination, "sources/prompt-assembly.js.txt"), assembly);
sources.push({ file: "sources/prompt-assembly.js.txt", sha256: hash(assembly) });
await writeFile(join(destination, "catalog.json"), raw);
await writeFile(join(destination, "manifest.json"), JSON.stringify({
  version: "2.1.301", artifactSha256: catalog.summary.artifact_sha256,
  catalogSha256: hash(raw), fragments: catalog.records.length, definitions: catalog.definitions.length,
  limits: catalog.summary.limits, sources,
}, null, 2) + "\n");
console.log(`Imported ${catalog.records.length} fragments, ${catalog.definitions.length} definitions and ${sources.length} readable source files.`);

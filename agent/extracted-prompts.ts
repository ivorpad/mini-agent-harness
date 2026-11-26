import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createHash } from "node:crypto";

export interface ExtractedPrompt {
  id: string; module: string; owner: string; category: string; description: string;
  text: string; expressions: string[]; kind: string; gates: string[];
  binary_file_start: number; binary_file_end: number;
  utf16_start: number; utf16_end: number; module_sha256: string; raw_literal_sha256: string;
}
interface PromptCatalog {
  summary: { artifact_sha256: string; limits: string[] };
  definitions: { module: string; owner: string; category: string; record_ids: string[] }[];
  records: ExtractedPrompt[];
}
export const promptArchivePath = resolve(import.meta.dir, "../prompts/claude-code-2.1.301");
const bytes = readFileSync(resolve(promptArchivePath, "catalog.json"));
export const promptManifest = JSON.parse(readFileSync(resolve(promptArchivePath, "manifest.json"), "utf8")) as {
  catalogSha256: string; fragments: number; definitions: number;
  sources: { file: string; sha256: string; module?: string; owner?: string }[];
};
if (createHash("sha256").update(bytes).digest("hex") !== promptManifest.catalogSha256)
  throw new Error("Extracted prompt catalog digest mismatch. Reimport the reviewed archive.");
export const extractedPrompts = JSON.parse(bytes.toString()) as PromptCatalog;
const byId = new Map(extractedPrompts.records.map(record => [record.id, record]));
if (byId.size !== promptManifest.fragments || extractedPrompts.definitions.length !== promptManifest.definitions)
  throw new Error("Extracted prompt catalog count mismatch");

export function extractedPrompt(id: string): ExtractedPrompt {
  const record = byId.get(id);
  if (!record) throw new Error(`Unknown extracted prompt: ${id}`);
  return record;
}

// Expressions are opaque keys. Never execute captured code or re-interpret inserted values.
export function renderExtractedPrompt(id: string, bindings: Record<string, string> = {}): string {
  const record = extractedPrompt(id);
  let cursor = 0, output = "";
  for (const expression of record.expressions) {
    if (!Object.hasOwn(bindings, expression)) throw new Error(`Unresolved expression in ${id}: ${expression}`);
    const token = `\${${expression}}`;
    const position = record.text.indexOf(token, cursor);
    if (position < 0) throw new Error(`Invalid template segmentation in ${id}`);
    output += record.text.slice(cursor, position) + bindings[expression];
    cursor = position + token.length;
  }
  return output + record.text.slice(cursor);
}


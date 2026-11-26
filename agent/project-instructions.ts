import { readFile, realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

export interface InstructionFile { path: string; content: string }
export type InstructionMode = "fallback" | "both" | "claude" | "agents";

// Local filesystem branch of the recovered agents_md plugin. Private managed and
// plugin-provided sources are not inferred from names or the ambient environment.
export async function projectInstructions(cwd: string, mode: InstructionMode = "fallback"): Promise<InstructionFile[]> {
  const ancestors: string[] = [];
  for (let directory = resolve(cwd); ; directory = dirname(directory)) {
    ancestors.unshift(directory);
    if (dirname(directory) === directory) break;
  }
  const seen = new Set<string>();
  const load = async (name: string): Promise<InstructionFile[]> => {
    const files: InstructionFile[] = [];
    for (const directory of ancestors) {
      const path = join(directory, name);
      try {
        const content = await readFile(path, "utf8");
        const identity = await realpath(path);
        if (!seen.has(identity)) { files.push({ path, content }); seen.add(identity); }
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    }
    return files;
  };
  if (mode === "agents") return load("AGENTS.md");
  const claude = await load("CLAUDE.md");
  if (mode === "claude" || mode === "fallback" && claude.length) return claude;
  return [...claude, ...await load("AGENTS.md")];
}

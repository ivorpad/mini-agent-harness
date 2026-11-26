import { mkdir, readFile, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import type { LocalMemoryPrompt } from "./prompt-reconstruction.ts";

/** Local substitute for the recovered file-memory backend. Memory remains in the
 * selected workspace so the existing file tools and OS sandbox enforce access. */
export async function loadLocalMemory(cwd: string, directory: string): Promise<LocalMemoryPrompt> {
  const root = await realpath(cwd), target = resolve(root, directory);
  const inside = (file: string) => { const offset = relative(root, file);
    if (offset === ".." || offset.startsWith("../") || isAbsolute(offset)) throw new Error("Memory directory must stay inside the workspace"); };
  inside(target);
  let ancestor = target;
  while (true) {
    try { inside(await realpath(ancestor)); break; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; ancestor = dirname(ancestor); }
  }
  await mkdir(target, { recursive: true, mode: 0o700 });
  inside(await realpath(target));
  const indexFile = resolve(target, "MEMORY.md");
  let indexContent = "";
  try {
    inside(await realpath(indexFile));
    const info = await stat(indexFile);
    if (!info.isFile()) throw new Error("Memory index must be a regular file");
    if (info.size > 2 * 1024 * 1024) throw new Error("Memory index exceeds 2 MiB; shorten MEMORY.md");
    indexContent = await readFile(indexFile, "utf8");
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  return { directory: target, indexFile, indexContent, indexLineLimit: 200 };
}

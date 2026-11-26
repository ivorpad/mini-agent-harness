import { afterAll, expect, test } from "bun:test";
import { mkdtemp, readFile, realpath, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SandboxManager } from "@anthropic-ai/sandbox-runtime";
import { createWorkspaceTools } from "../tools/workspace-tools.ts";
import { ToolExecutor } from "../tools/tool-executor.ts";
import { Permissions } from "../agent/permissions.ts";
import type { ToolInput } from "../tools/tool.ts";

const root = await realpath(await mkdtemp(join(tmpdir(), "workspace-parity-")));
const tools = createWorkspaceTools({ root });
const executor = new ToolExecutor({ permissions: new Permissions("bypassPermissions") });
const run = (name: string, args: ToolInput) => executor.execute(tools.find(tool => tool.name === name)!, args);
const hostTest = test.skipIf(process.env.MINI_HARNESS_SANDBOX === "1");
afterAll(async () => { await SandboxManager.reset(); await rm(root, { recursive: true, force: true }); });

hostTest("real workspace writes require a read and reject changes since that read", async () => {
  const file = join(root, "existing.txt");
  await writeFile(file, "first\n");
  await expect(run("write", { file_path: file, content: "blocked" })).rejects.toThrow("Read the existing file");
  expect(await readFile(file, "utf8")).toBe("first\n");
  const read = JSON.parse(await run("read", { file_path: file }));
  expect(read.content).toContain("first");
  expect(read.__snapshot).toBeUndefined();
  await writeFile(file, "external\n");
  await expect(run("edit", { file_path: file, old_string: "external", new_string: "blocked" })).rejects.toThrow("changed since read");
  expect(await readFile(file, "utf8")).toBe("external\n");
  await run("read", { path: "existing.txt" });
  await run("edit", { path: "existing.txt", oldText: "external", newText: "accepted" });
  expect(await readFile(file, "utf8")).toBe("accepted\n");
});

hostTest("Edit replace_all and legacy bindings share the same write boundary", async () => {
  await run("write", { file_path: "repeat.txt", content: "same same" });
  await expect(run("edit", { file_path: "repeat.txt", old_string: "same", new_string: "new" })).rejects.toThrow("more than once");
  const result = JSON.parse(await run("edit", { file_path: "repeat.txt", old_string: "same", new_string: "new", replace_all: true }));
  expect(result.replacements).toBe(2);
  expect(await readFile(join(root, "repeat.txt"), "utf8")).toBe("new new");
  await expect(run("write", { file_path: "repeat.txt", path: "other.txt", content: "bad" })).rejects.toThrow("Conflicting");
  await expect(run("edit", { file_path: "repeat.txt", old_string: "new", new_string: "new" })).rejects.toThrow("must differ");
});

hostTest("partial and serialized-output truncation never grant overwrite approval", async () => {
  await writeFile(join(root, "partial.txt"), "first\nsecond\n");
  await run("read", { file_path: "partial.txt", limit: 1 });
  await expect(run("write", { file_path: "partial.txt", content: "bad" })).rejects.toThrow("Read the existing file");
  // Control characters expand to six JSON characters each before shell capture.
  await writeFile(join(root, "escaped.txt"), "\u0001".repeat(60_000));
  const output = JSON.parse(await run("read", { file_path: "escaped.txt" }));
  expect(output.truncated).toBe(true);
  expect(output.content.length).toBeGreaterThan(0);
  await expect(run("write", { file_path: "escaped.txt", content: "bad" })).rejects.toThrow("Read the existing file");
});

hostTest("Grep implements recovered modes and flags; Glob honors its directory", async () => {
  await mkdir(join(root, "search"));
  await writeFile(join(root, "search", "example.ts"), "Alpha\nbeta\nAlpha\n");
  const files = JSON.parse(await run("grep", { pattern: "alpha", path: "search", "-i": true }));
  expect(files.mode).toBe("files_with_matches");
  expect(files.matches).toHaveLength(1);
  const lines = JSON.parse(await run("grep", { pattern: "Alpha", path: "search", output_mode: "content", head_limit: 1, offset: 1 }));
  expect(lines.matches).toHaveLength(1);
  expect(lines.matches[0]).toContain("3:Alpha");
  const count = JSON.parse(await run("grep", { pattern: "Alpha", path: "search", output_mode: "count" }));
  expect(count.matches[0]).toEndWith(":2");
  const glob = JSON.parse(await run("glob", { pattern: "*.ts", path: "search" }));
  expect(glob.files).toEqual(["search/example.ts"]);
});

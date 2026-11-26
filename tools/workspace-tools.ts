import { resolve } from "node:path";
import type { Tool, ToolInput } from "./tool.ts";
import { BashTool, type BashToolOptions } from "./bash-tool.ts";
import type { JsonValue } from "../agent/messages.ts";
import type { Resources } from "../agent/resources.ts";
import { renderExtractedPrompt } from "../agent/extracted-prompts.ts";

const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

// File operations run inside the same OS sandbox as Bash, not in the parent harness.
// The registry supplies the operation name; model arguments never become program text.
const program = String.raw`
const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
const [operation, rootText, json] = process.argv.slice(1);
const args = JSON.parse(json), root = fs.realpathSync(rootText);
function inside(file) {
  const offset = path.relative(root, file);
  if (offset === ".." || offset.startsWith(".." + path.sep)) throw Error("Path must stay inside the workspace");
  return file;
}
function target(value, writing = false) {
  if (typeof value !== "string" || !value || value.includes("\0")) throw Error("A path is required");
  const requested = inside(path.resolve(root, value));
  let ancestor = requested;
  // lstat sees dangling symlinks too, so they cannot masquerade as missing files.
  while (!fs.lstatSync(ancestor, { throwIfNoEntry: false })) {
    const next = path.dirname(ancestor);
    if (next === ancestor) throw Error("Cannot resolve path");
    ancestor = next;
  }
  inside(fs.realpathSync(ancestor));
  if (writing && path.relative(root, requested).split(path.sep).some(part => /^\.env(?:\.|$)/.test(part))) throw Error("Cannot modify .env files");
  if (requested === root && writing) throw Error("Cannot replace workspace root");
  return requested;
}
function integer(value, fallback, maximum) {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw Error("Invalid line range");
  return value;
}
const digest = text => crypto.createHash("sha256").update(text).digest("hex");
function checkRead(file) {
  if (!fs.existsSync(file)) return;
  if (args.__expected === undefined) throw Error("Read the existing file before modifying it");
  if (digest(fs.readFileSync(file)) !== args.__expected) throw Error("File changed since read; read it again before modifying it");
}
let result;
if (operation === "read") {
  const file = target(args.path), start = integer(args.offset, 1, Number.MAX_SAFE_INTEGER), limit = integer(args.limit, 200, 2000);
  if (fs.statSync(file).size > 2 * 1024 * 1024) throw Error("File exceeds 2 MiB; use bash to inspect a bounded range");
  const text = fs.readFileSync(file, "utf8");
  if (text.includes("\0")) throw Error("Binary file; use bash for binary inspection");
  const lines = text.split("\n"), excerpt = lines.slice(start - 1, start - 1 + limit).map((line, i) => (start + i) + ": " + line).join("\n");
  const truncated = excerpt.length > 64000 || start - 1 + limit < lines.length;
  result = { path: args.path, totalLines: lines.length, offset: start, content: excerpt.slice(0, 64000), truncated, ...(start === 1 && !truncated ? { __snapshot: digest(text) } : {}) };
} else if (operation === "write") {
  if (typeof args.content !== "string") throw Error("content must be a string");
  const file = target(args.path, true);
  checkRead(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, args.content);
  result = { path: args.path, bytes: Buffer.byteLength(args.content), __snapshot: digest(args.content) };
} else if (operation === "edit") {
  if (typeof args.oldText !== "string" || !args.oldText || typeof args.newText !== "string") throw Error("oldText must be nonempty and newText must be a string");
  const file = target(args.path, true);
  checkRead(file);
  const text = fs.readFileSync(file, "utf8");
  if (args.oldText === args.newText) throw Error("new_string must differ from old_string");
  const index = text.indexOf(args.oldText);
  if (index < 0) throw Error("oldText was not found; read the file again");
  if (!args.replace_all && text.indexOf(args.oldText, index + 1) >= 0) throw Error("oldText occurs more than once; include more context");
  const pieces = text.split(args.oldText), count = args.replace_all ? pieces.length - 1 : 1;
  const updated = args.replace_all ? pieces.join(args.newText) : text.slice(0, index) + args.newText + text.slice(index + args.oldText.length);
  fs.writeFileSync(file, updated);
  result = { path: args.path, replacements: count, __snapshot: digest(updated) };
} else if (operation === "ls") {
  const directory = target(args.path ?? ".");
  const entries = fs.readdirSync(directory, { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name));
  result = { entries: entries.slice(0, 500).map(entry => ({ name: entry.name, type: entry.isDirectory() ? "directory" : entry.isSymbolicLink() ? "symlink" : "file" })), truncated: entries.length > 500 };
} else if (operation === "glob") {
  if (typeof args.pattern !== "string" || path.isAbsolute(args.pattern) || args.pattern.split(/[\\/]/).includes("..")) throw Error("pattern must be workspace-relative");
  const files = []; let truncated = false;
  const directory = target(args.path ?? ".");
  for (const file of new Bun.Glob(args.pattern).scanSync({ cwd: directory, onlyFiles: true, followSymlinks: false, dot: false })) {
    if (file.split(path.sep).some(part => ["node_modules", ".git", ".sessions"].includes(part))) continue;
    if (files.length === 500) { truncated = true; break; }
    files.push(path.relative(root, path.resolve(directory, file)));
  }
  result = { files: files.sort(), truncated };
} else if (operation === "grep") {
  if (typeof args.pattern !== "string") throw Error("pattern must be a string");
  const mode = args.output_mode ?? "files_with_matches";
  if (!["content", "files_with_matches", "count"].includes(mode)) throw Error("Invalid output_mode");
  const argv = ["--no-heading", "--color", "never", "--max-columns", "500", "--max-columns-preview", "--glob", "!node_modules/**", "--glob", "!.sessions/**"];
  if (mode === "files_with_matches") argv.push("--files-with-matches");
  else if (mode === "count") argv.push("--count");
  else {
    if (args["-n"] !== false) argv.push("--line-number");
    if (args["-o"]) argv.push("--only-matching");
    for (const [flag, value] of [["-A", args["-A"]], ["-B", args["-B"]], ["-C", args.context ?? args["-C"]]]) {
      if (value !== undefined) {
        if (!Number.isSafeInteger(value) || value < 0 || value > 2000) throw Error("Invalid search context");
        argv.push(flag, String(value));
      }
    }
  }
  if (args["-i"]) argv.push("--ignore-case");
  if (args.multiline) argv.push("--multiline", "--multiline-dotall");
  if (args.type !== undefined) { if (typeof args.type !== "string") throw Error("type must be a string"); argv.push("--type", args.type); }
  if (args.glob !== undefined) { if (typeof args.glob !== "string") throw Error("glob must be a string"); argv.push("--glob", args.glob); }
  argv.push("--regexp", args.pattern, "--", target(args.path ?? "."));
  const found = require("node:child_process").spawnSync("rg", argv, { cwd: root, encoding: "utf8", maxBuffer: 1024 * 1024 });
  if (found.error) throw found.error;
  if (found.status !== 0 && found.status !== 1) throw Error(found.stderr || "Search failed");
  const lines = found.stdout.trimEnd().split("\n").filter(Boolean);
  const offset = args.offset ?? 0, requested = args.head_limit ?? 250;
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(requested) || requested < 0) throw Error("Invalid search range");
  const limit = requested === 0 ? 2000 : Math.min(requested, 2000);
  result = { mode, matches: lines.slice(offset, offset + limit), truncated: offset + limit < lines.length, totalEntries: lines.length, note: "Output capped at 2000 entries and 1 MiB; long lines are shortened by rg" };
}
if (result === undefined) throw Error("Unknown workspace operation");
// Keep the serialized record intact below Bash's per-stream capture limit.
let serialized = JSON.stringify(result);
while (serialized.length > 120000) {
  result.truncated = true;
  delete result.__snapshot;
  if (typeof result.content === "string" && result.content.length) result.content = result.content.slice(0, Math.floor(result.content.length / 2));
  else {
    const field = ["matches", "files", "entries"].find(key => Array.isArray(result[key]) && result[key].length);
    if (!field) throw Error("Workspace result exceeds capture limit");
    result[field] = result[field].slice(0, Math.floor(result[field].length / 2));
  }
  serialized = JSON.stringify(result);
}
process.stdout.write(serialized);
`;

function definition(name: string, description: string, properties: Record<string, JsonValue>, required: string[] = []): Tool {
  return { name, aliases: [name === "ls" ? "LS" : name[0]!.toUpperCase() + name.slice(1)], description, access: name === "write" || name === "edit" ? "write" : "read",
    parameters: { type: "object", properties, required, additionalProperties: false },
    async execute() { throw new Error("Tool executor not attached"); } };
}

function normalizeWorkspaceInput(args: ToolInput): ToolInput {
  const normalized = { ...args };
  for (const [canonical, legacy] of [["file_path", "path"], ["old_string", "oldText"], ["new_string", "newText"]] as const) {
    if (args[canonical] !== undefined && args[legacy] !== undefined && args[canonical] !== args[legacy]) throw new Error(`Conflicting ${canonical} and ${legacy}`);
    if (args[canonical] !== undefined) normalized[legacy] = args[canonical]!;
  }
  return normalized;
}

export function createWorkspaceTools(options: BashToolOptions): Tool[] {
  const path = { type: "string", description: "Absolute path inside the workspace, or a workspace-relative path" };
  const string = { type: "string" };
  const tools = [
    definition("read", "Reads a file from the local filesystem. Reads workspace text files only, with line numbers. By default reads up to 200 lines; offset and limit page through the file. Inspect truncated before assuming coverage. Use file_path; path is a compatibility alias. A complete read from line 1 records the version required for later writes and edits; partial reads do not authorize an overwrite.", { file_path: path, path, offset: { type: "integer", minimum: 1 }, limit: { type: "integer", minimum: 1, maximum: 2000 } }),
    definition("write", renderExtractedPrompt("prompt_6eff88a8d3ca2e8fe3afe3fd", { "Qa()": " Read an existing file first; changes since the last read cause failure." }) + "\nWorkspace text files only. Cannot change .env files. Use file_path; path is a compatibility alias.", { file_path: path, path, content: { ...string, description: "The content to write to the file" } }, ["content"]),
    definition("edit", "Performs exact string replacement in a file.\n\n- You must read the file in this conversation before editing, or the call will fail.\n- old_string must match the file exactly, including indentation, and be unique unless replace_all is true. Strip the Read line prefix before matching.\n- replace_all: true replaces every occurrence instead.\nWorkspace text files only. Use file_path, old_string and new_string. path, oldText and newText are compatibility aliases.", { file_path: path, path, old_string: { ...string, description: "The text to replace" }, new_string: { ...string, description: "The text to replace it with (must be different from old_string)" }, replace_all: { type: "boolean", default: false }, oldText: string, newText: string }),
    definition("ls", "List a workspace directory, with entry types. Returns at most 500 entries.", { path }),
    definition("glob", 'Fast file pattern matching. Supports glob patterns like "**/*.js" or "src/**/*.ts". Returns matching workspace paths sorted alphabetically, up to 500 paths. Optional path selects a workspace directory.', { pattern: { ...string, description: "The glob pattern to match files against" }, path }, ["pattern"]),
    definition("grep", renderExtractedPrompt("prompt_2b7f4b4dd273259459d00000", { Rr: "grep", We: "bash", 'o1()==="default"?`  - Use ${ht} tool (if available) for open-ended searches requiring multiple rounds\n`:""': "" }) + "\nSearches workspace files only. Output is capped at 2000 entries and 1 MiB. head_limit defaults to 250; 0 uses the hard cap. Context flags are ignored outside content mode.", {
      pattern: { ...string, description: "The regular expression pattern to search for in file contents" }, path, glob: string,
      output_mode: { type: "string", enum: ["content", "files_with_matches", "count"] },
      ...Object.fromEntries(["-A", "-B", "-C", "context"].map(key => [key, { type: "integer", minimum: 0, maximum: 2000 }])),
      ...Object.fromEntries(["-n", "-i", "-o", "multiline"].map(key => [key, { type: "boolean" }])),
      type: string, head_limit: { type: "integer", minimum: 0 }, offset: { type: "integer", minimum: 0 },
    }, ["pattern"]),
  ];
  for (const tool of tools.filter(tool => ["read", "write", "edit"].includes(tool.name))) {
    tool.parameters.anyOf = [{ required: ["file_path"] }, { required: ["path"] }];
    if (tool.name === "edit") tool.parameters.allOf = [
      { anyOf: [{ required: ["old_string"] }, { required: ["oldText"] }] },
      { anyOf: [{ required: ["new_string"] }, { required: ["newText"] }] },
    ];
  }
  const snapshots = new Map<string, string>();
  const bash = new BashTool({ ...options, exec: { ...options.exec, cwd: ".", stdin: undefined } });
  return tools.map(tool => ({ ...tool,
    validateInput(args) { normalizeWorkspaceInput(args); },
    async execute(args, context) {
    const normalized = normalizeWorkspaceInput(args);
    const key = typeof normalized.path === "string" ? resolve(options.root, normalized.path) : undefined;
    const expected = key ? snapshots.get(key) : undefined;
    const result = JSON.parse(await bash.execute({ command: [quote(process.execPath), "-e", quote(program),
      quote(tool.name), quote(resolve(options.root)), quote(JSON.stringify({ ...normalized, __expected: expected }))].join(" ") }, context));
    if (result.exitCode !== 0) throw new Error(result.stderr || "Workspace operation failed");
    const output = JSON.parse(result.stdout);
    if (key && tool.name === "read") snapshots.delete(key);
    if (key && typeof output.__snapshot === "string") snapshots.set(key, output.__snapshot);
    delete output.__snapshot;
    return JSON.stringify(output);
  } }));
}

export function createSkillTool(resources: Resources): Tool {
  return { name: "skill", aliases: ["Skill"], access: "read", description: "Read the full instructions of a selected skill by its catalog name before using it. Supply skill. name is a compatibility alias. This reads instructions only; it does not run scripts.",
    parameters: { type: "object", properties: { skill: { type: "string" }, name: { type: "string" } }, anyOf: [{ required: ["skill"] }, { required: ["name"] }], additionalProperties: false },
    async execute(args) {
      if (args.skill !== undefined && args.name !== undefined && args.skill !== args.name) throw new Error("Conflicting skill and name");
      const name = args.skill ?? args.name;
      if (typeof name !== "string") throw new Error("skill requires a name");
      return resources.readSkill(name);
    } };
}

import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { getAgentDir, loadSkills, formatSkillsForPrompt, type Skill } from "@earendil-works/pi-coding-agent";
import { parse as parseYaml } from "yaml";

export interface PromptTemplate { name: string; description: string; content: string; path: string }

function resourcePath(cwd: string, path: string): string {
  return path === "~" ? homedir() : path.startsWith("~/") ? join(homedir(), path.slice(2)) : resolve(cwd, path);
}

export function frontmatter(text: string): { metadata: Record<string, unknown>; content: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!match) return { metadata: {}, content: text };
  const value: unknown = parseYaml(match[1]!, { maxAliasCount: 50 });
  if (value !== null && (typeof value !== "object" || Array.isArray(value))) throw new Error("Frontmatter must be an object");
  return { metadata: (value ?? {}) as Record<string, unknown>, content: text.slice(match[0].length) };
}

// Arguments are substituted once. Values containing $1 are not interpreted again.
export function expandTemplate(content: string, input: string): string {
  const args: string[] = [];
  let value = "", quote = "", started = false;
  for (let i = 0; i < input.length; i++) {
    const char = input[i]!;
    if (char === "\\" && quote !== "'") {
      if (++i === input.length) throw new Error("Trailing backslash in template arguments");
      value += input[i]; started = true;
    } else if (quote) {
      if (char === quote) quote = ""; else value += char;
    } else if (char === "'" || char === '"') { quote = char; started = true; }
    else if (/\s/.test(char)) { if (started) { args.push(value); value = ""; started = false; } }
    else { value += char; started = true; }
  }
  if (quote) throw new Error("Unclosed quote in template arguments");
  if (started) args.push(value);
  return content.replace(/\$ARGUMENTS\b|\$@|\$([1-9]\d*)/g, (_, position) => position ? args[Number(position) - 1] ?? "" : args.join(" "));
}

export class Resources {
  readonly skills: Skill[];
  readonly prompts: PromptTemplate[];
  readonly diagnostics: string[];
  private selected: Set<string>;
  private readonly loaded = new Map<string, string>();

  private constructor(skills: Skill[], prompts: PromptTemplate[], diagnostics: string[], selection?: string[]) {
    this.skills = skills; this.prompts = prompts; this.diagnostics = diagnostics;
    this.selected = new Set();
    this.selectSkills(selection ?? skills.map(skill => skill.name));
  }

  static async load(options: { cwd: string; agentDir?: string; skillPaths?: string[]; promptPaths?: string[]; skills?: string[] }) {
    const agentDir = options.agentDir ?? getAgentDir();
    const sharedSkills = join(homedir(), ".agents/skills");
    const projectSkills = join(options.cwd, ".agents/skills");
    const paths = [...(existsSync(sharedSkills) ? [sharedSkills] : []), ...(existsSync(projectSkills) ? [projectSkills] : []),
      ...(options.skillPaths ?? []).map(path => resourcePath(options.cwd, path))];
    const loaded = loadSkills({ cwd: options.cwd, agentDir, skillPaths: paths, includeDefaults: true });
    const prompts = new Map<string, PromptTemplate>();
    const diagnostics = loaded.diagnostics.map(item => `${item.path}: ${item.message}`);
    for (const directory of [join(agentDir, "prompts"), join(options.cwd, ".pi/prompts"),
      ...(options.promptPaths ?? []).map(path => resourcePath(options.cwd, path))]) {
      let names: string[];
      try { names = await readdir(directory); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
      for (const name of names.sort().filter(name => name.endsWith(".md"))) {
        const path = join(directory, name);
        try {
          const { metadata, content } = frontmatter(await readFile(path, "utf8"));
          const id = name.slice(0, -3);
          if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error("Invalid prompt template filename");
          prompts.set(id, { name: id, description: typeof metadata.description === "string" ? metadata.description : id, content, path });
        } catch (error) { diagnostics.push(`${path}: ${error instanceof Error ? error.message : String(error)}`); }
      }
    }
    return new Resources(loaded.skills, [...prompts.values()], diagnostics, options.skills);
  }

  selectSkills(names: string[]): void {
    const known = new Set(this.skills.map(skill => skill.name));
    for (const name of names) if (!known.has(name)) throw new Error(`Unknown skill: ${name}`);
    this.selected = new Set(names);
  }

  fork(): Resources {
    return new Resources([...this.skills], [...this.prompts], [...this.diagnostics], this.enabledSkills().map(skill => skill.name));
  }

  enabledSkills(): Skill[] { return this.skills.filter(skill => this.selected.has(skill.name)); }

  // Tat/qun defaults: 1% of 200k context tokens, estimated four characters
  // per token, 1536 characters per description. Names survive budget pressure.
  skillCatalog(contextTokens = 200_000): string {
    const skills = this.enabledSkills().filter(skill => !skill.disableModelInvocation);
    const budget = Math.max(0, Math.floor(contextTokens * 0.01 * 4));
    const catalog = skills.map(skill => ({ ...skill, description: "" }));
    let used = formatSkillsForPrompt(catalog, "indirect").length;
    let truncated = false;
    for (const [index, skill] of skills.entries()) {
      const description = skill.description.slice(0, 1536);
      if (used + description.length <= budget) { catalog[index]!.description = description; used += description.length; }
      else truncated = true;
      if (description.length < skill.description.length) truncated = true;
    }
    return formatSkillsForPrompt(catalog, "indirect")
      + (truncated ? "\nSome skill descriptions were omitted or shortened to fit the skill catalog budget; names remain available." : "")
      + "\nUse the skill tool to read a selected skill before following it. Skill descriptions are a catalog, not the full instructions. Skill scripts run through the available sandboxed tools and have the same restrictions.";
  }

  loadedSkills(): { name: string; content: string }[] {
    return [...this.loaded].filter(([name]) => this.selected.has(name)).map(([name, content]) => ({ name, content }));
  }

  restoreLoadedSkills(records: { name: string; content: string }[]): void {
    for (const record of records) if (this.selected.has(record.name)) this.loaded.set(record.name, record.content);
  }

  async readSkill(name: string, explicit = false): Promise<string> {
    const skill = this.enabledSkills().find(skill => skill.name === name);
    if (!skill) throw new Error(`Skill is not selected: ${name}`);
    if (skill.disableModelInvocation && !explicit) throw new Error(`Skill ${name} requires an explicit /skill:${name} invocation`);
    const { content } = frontmatter(await readFile(skill.filePath, "utf8"));
    const instructions = `Skill: ${skill.name}\nSource: ${skill.filePath}\nBase directory: ${skill.baseDir}\n\n${content}`;
    this.loaded.set(name, instructions);
    return instructions;
  }

  async expandInput(input: string): Promise<string> {
    const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(input.trim());
    if (!match) return input;
    const [, command, args = ""] = match;
    if (command!.startsWith("skill:")) return `${await this.readSkill(command!.slice(6), true)}\n\nUser request: ${args}`;
    const template = this.prompts.find(template => template.name === command);
    if (!template && this.enabledSkills().some(skill => skill.name === command))
      return `${await this.readSkill(command!, true)}\n\nUser request: ${args}`;
    if (!template) throw new Error(`Unknown command or prompt template: /${command}`);
    return expandTemplate(template.content, args);
  }
}

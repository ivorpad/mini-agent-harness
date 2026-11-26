import type { Tool } from "./tool.ts";

type ToolSource = readonly Tool[] | (() => readonly Tool[]);
export interface ToolRegistryOptions {
  base: ToolSource;
  machineMcpTools?: ToolSource;
  sessionMcpTools?: ToolSource;
  aliases?: Record<string, string>;
  advertises?(tool: Tool): boolean;
}
const read = (source: ToolSource | undefined): readonly Tool[] => typeof source === "function" ? source() : source ?? [];
const first = (tools: readonly Tool[]): Tool[] => {
  const names = new Set<string>();
  return tools.filter(tool => !names.has(tool.name) && !!names.add(tool.name));
};
const sorted = (tools: readonly Tool[]) => [...tools].sort((a, b) => a.name.localeCompare(b.name));

/** Local subset of g3's dynamic pool and pn/Ol first-wins name/alias lookup. */
export class ToolRegistry {
  constructor(readonly options: ToolRegistryOptions) {}
  getAllBaseTools(): Tool[] { return [...read(this.options.base)]; }
  getTools(): Tool[] { return this.getAllBaseTools().filter(tool => this.available(tool)); }
  private available(tool: Tool): boolean {
    return (tool.isEnabled?.() ?? true) && (this.options.advertises?.(tool) ?? true);
  }
  assembleToolPool(extra: readonly Tool[] = []): Tool[] {
    const mcp = first([...read(this.options.machineMcpTools), ...read(this.options.sessionMcpTools), ...extra])
      .filter(tool => this.available(tool));
    return first([...sorted(this.getTools()), ...sorted(mcp)]);
  }
  lookup(name: string, pool: readonly Tool[] = this.assembleToolPool()): Tool | undefined {
    const configured = this.options.aliases?.[name];
    if (configured !== undefined && configured !== name) name = configured;
    const names = new Map<string, Tool>();
    for (const tool of pool) {
      for (const key of [tool.name, ...tool.aliases ?? []]) if (!names.has(key)) names.set(key, tool);
    }
    return names.get(name);
  }
}

import { expect, test } from "bun:test";
import { ToolRegistry } from "../tools/tool-registry.ts";
import type { Tool } from "../tools/tool.ts";
const tool = (name: string, aliases: string[] = []): Tool => ({ name, aliases, description: name, parameters: {}, async execute() { return name; } });

test("registry assembles sorted dynamic pools with first source winning duplicate contracts", () => {
  const builtin = tool("read", ["Read"]), machine = tool("remote"), session = tool("remote");
  let enabled = true;
  const gated = { ...tool("gated"), isEnabled: () => enabled };
  const registry = new ToolRegistry({ base: () => [builtin, gated], machineMcpTools: [machine], sessionMcpTools: [session, tool("read")] });
  expect(registry.assembleToolPool().map(t => t.name)).toEqual(["gated", "read", "remote"]);
  expect(registry.lookup("remote")).toBe(machine);
  expect(registry.lookup("Read")).toBe(builtin);
  enabled = false;
  expect(registry.lookup("gated")).toBeUndefined();
  expect(registry.getAllBaseTools()).toContain(gated);
});

test("lookup preserves first alias owner and configured aliases use the same selected pool", () => {
  const first = tool("a", ["shared", "b"]), second = tool("b", ["shared"]);
  const registry = new ToolRegistry({ base: [first, second], aliases: { old: "shared" } });
  const pool = registry.assembleToolPool();
  expect(registry.lookup("shared", pool)).toBe(first);
  expect(registry.lookup("b", pool)).toBe(first);
  expect(registry.lookup("old", pool)).toBe(first);
  expect(registry.lookup("b", [second])).toBe(second);
});

test("advertisement filtering runs for MCP tools as well as base tools", () => {
  const registry = new ToolRegistry({ base: [tool("base")], sessionMcpTools: [tool("remote")], advertises: t => t.name !== "remote" });
  expect(registry.assembleToolPool().map(t => t.name)).toEqual(["base"]);
  expect(registry.lookup("remote")).toBeUndefined();
});

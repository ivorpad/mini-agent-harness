import { afterAll, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Permissions } from "../agent/permissions.ts";
import { ToolExecutor } from "../tools/tool-executor.ts";
import { Hooks, parseHookResult } from "../tools/hooks.ts";
import type { Tool } from "../tools/tool.ts";

const root = await mkdtemp(join(tmpdir(), "tool-lifecycle-"));
afterAll(() => rm(root, { recursive: true, force: true }));
function writer(name: string): Tool {
  return { name: "write", access: "write", description: "test file writer",
    parameters: { type: "object", properties: { content: { type: "string" } }, required: ["content"], additionalProperties: false },
    async validateInput(args) { if (args.content === "invalid") throw new Error("Content refused by tool"); },
    async execute(args) { await writeFile(join(root, name), args.content as string); return "written"; } };
}
const signal = () => new AbortController().signal;

test("deny rules beat bypass and approving hooks before real file writes", async () => {
  const permissions = new Permissions("bypassPermissions", { rules: [
    { tool: "w*", behavior: "allow" }, { tool: "write", behavior: "deny", arguments: { content: "blocked*" } },
  ] });
  const executor = new ToolExecutor({ permissions, hooks: [{ event: "PreToolUse", callback: () => ({ decision: "allow" }) }] });
  await expect(executor.execute(writer("denied"), { content: "blocked text" })).rejects.toThrow("deny rule");
  await expect(readFile(join(root, "denied"))).rejects.toThrow();
  await executor.execute(writer("allowed"), { content: "allowed text" });
  expect(await readFile(join(root, "allowed"), "utf8")).toBe("allowed text");
});

test("ask rules, MCP ceilings and protected safety asks survive bypass", async () => {
  const permissions = new Permissions("bypassPermissions", { rules: [{ tool: "write", behavior: "ask" }] });
  const tool = writer("asks");
  expect(await permissions.evaluate(tool, { content: "x" }, signal())).toMatchObject({ behavior: "ask", source: "rule" });
  permissions.rules = [];
  expect(await permissions.evaluate({ ...tool, effectiveMaxPermission: "ask" }, {}, signal())).toMatchObject({ behavior: "ask", protected: true });
  expect(await permissions.evaluate({ ...tool, checkPermissions: () => ({ behavior: "ask", protected: true }) }, {}, signal())).toMatchObject({ behavior: "ask", source: "tool" });
  const executor = new ToolExecutor({ permissions, hooks: [{ event: "PreToolUse", callback: () => ({ decision: "allow" }) }] });
  await expect(executor.execute({ ...tool, effectiveMaxPermission: "ask" }, { content: "x" })).rejects.toThrow("Permission required");
});

test("managed hook denial dominates user allow and never invokes the tool", async () => {
  const order: string[] = [];
  const executor = new ToolExecutor({ permissions: new Permissions("bypassPermissions"), hooks: [
    { event: "PreToolUse", source: "user", callback: () => { order.push("user"); return { decision: "allow" }; } },
    { event: "PreToolUse", source: "managed", callback: () => { order.push("managed"); return { decision: "deny", reason: "policy" }; } },
  ] });
  await expect(executor.execute(writer("managed"), { content: "x" })).rejects.toThrow("policy");
  expect(order).toEqual(["managed", "user"]);
  await expect(readFile(join(root, "managed"))).rejects.toThrow();
});

test("hook input rewrites rerun schema and tool validation before permission or writes", async () => {
  for (const content of [42, "invalid"]) {
    const executor = new ToolExecutor({ permissions: new Permissions("bypassPermissions"), hooks: [
      { event: "PreToolUse", callback: () => ({ decision: "allow", updatedInput: { content } }) },
    ] });
    await expect(executor.execute(writer("rewrite-invalid"), { content: "original" })).rejects.toThrow();
  }
  await expect(readFile(join(root, "rewrite-invalid"))).rejects.toThrow();
});

test("PermissionRequest rewrites are checked against deny rules after a hook approval", async () => {
  const permissions = new Permissions("default", { rules: [{ tool: "write", behavior: "deny", arguments: { content: "denied" } }] });
  const executor = new ToolExecutor({ permissions, hooks: [
    { event: "PermissionRequest", callback: () => ({ decision: "allow", updatedInput: { content: "denied" } }) },
  ] });
  await expect(executor.execute(writer("rewrite-deny"), { content: "original" })).rejects.toThrow("deny rule");
  await expect(readFile(join(root, "rewrite-deny"))).rejects.toThrow();
});

test("real command hooks see JSON input, approve rewritten writes and transform results", async () => {
  const script = join(root, "hook.cjs");
  await writeFile(script, `let input="";process.stdin.on("data",c=>input+=c);process.stdin.on("end",()=>{const h=JSON.parse(input);if(h.hook_event_name!=="PermissionRequest"||h.tool_name!=="write")process.exit(3);console.log(JSON.stringify({hookSpecificOutput:{hookEventName:"PermissionRequest",decision:{behavior:"allow",updatedInput:{content:"rewritten"}}}}));});`);
  const events: string[] = [];
  const context: string[] = [];
  const executor = new ToolExecutor({ permissions: new Permissions(), cwd: root, onHook: event => events.push(event.event), onContext: text => context.push(text), hooks: [
    { event: "PermissionRequest", command: `${JSON.stringify(process.execPath)} ${JSON.stringify(script)}` },
    { event: "PostToolUse", callback: input => ({ updatedOutput: `${input.output}: observed`, additionalContext: "write verified" }) },
  ] });
  expect(await executor.execute(writer("command"), { content: "original" })).toBe("written: observed");
  expect(await readFile(join(root, "command"), "utf8")).toBe("rewritten");
  expect(events).toEqual(["PermissionRequest", "PostToolUse"]);
  expect(context).toEqual(["write verified"]);
});

test("failure hooks observe execution failures, not preflight denials or completed writes", async () => {
  const failures: string[] = [];
  const executor = new ToolExecutor({ permissions: new Permissions("bypassPermissions"), hooks: [
    { event: "PostToolUseFailure", callback: input => { failures.push(input.error!); return {}; } },
    { event: "PostToolUse", callback: () => { throw new Error("post failed"); } },
  ] });
  await expect(executor.execute({ ...writer("failed"), execute: async () => { throw new Error("tool failed"); } }, { content: "x" })).rejects.toThrow("tool failed");
  await expect(executor.execute(writer("preflight"), { content: "invalid" })).rejects.toThrow("Content refused");
  await expect(executor.execute(writer("post"), { content: "x" })).rejects.toThrow("post failed");
  expect(failures).toEqual(["tool failed"]);
  expect(await readFile(join(root, "post"), "utf8")).toBe("x");
});

test("aborting a live command hook kills it before it can write", async () => {
  const controller = new AbortController();
  const script = join(root, "delayed.cjs");
  await writeFile(script, `process.stdin.resume();setTimeout(()=>{require("fs").writeFileSync(${JSON.stringify(join(root, "late"))},"late");console.log("{}");},1000);`);
  const hooks = new Hooks({ hooks: [{ event: "PreToolUse", command: `${JSON.stringify(process.execPath)} ${JSON.stringify(script)}` }] });
  const running = hooks.run({ event: "PreToolUse" }, controller.signal);
  setTimeout(() => controller.abort(new Error("cancelled fixture")), 30);
  await expect(running).rejects.toThrow();
  await expect(readFile(join(root, "late"))).rejects.toThrow();
});

test("hook protocol rejects malformed responses and mismatched event identity", () => {
  expect(() => parseHookResult({ hookSpecificOutput: { hookEventName: "PostToolUse", permissionDecision: "allow" } }, "PreToolUse")).toThrow("different event");
  expect(() => parseHookResult({ updatedInput: [] }, "PreToolUse")).toThrow("object");
  expect(() => parseHookResult({ decision: "defer" }, "PreToolUse")).toThrow("Unsupported");
});

test("PermissionRequest approval cannot waive protected tool or ask-rule requirements", async () => {
  for (const protectedTool of [
    { ...writer("protected"), checkPermissions: () => ({ behavior: "ask" as const, protected: true, reason: "safety requirement" }) },
    { ...writer("protected"), effectiveMaxPermission: "ask" as const },
  ]) {
    const executor = new ToolExecutor({ permissions: new Permissions("bypassPermissions"), hooks: [
      { event: "PermissionRequest", callback: () => ({ decision: "allow" }) },
    ] });
    await expect(executor.execute(protectedTool, { content: "x" })).rejects.toThrow("Permission required");
  }
  await expect(readFile(join(root, "protected"))).rejects.toThrow();
});

test("later hook rewrites discard an earlier approval of a different input", async () => {
  const executor = new ToolExecutor({ permissions: new Permissions(), hooks: [
    { event: "PreToolUse", source: "managed", callback: () => ({ decision: "allow" }) },
    { event: "PreToolUse", source: "user", callback: () => ({ updatedInput: { content: "changed" } }) },
  ] });
  await expect(executor.execute(writer("stale-approval"), { content: "original" })).rejects.toThrow("Permission required");
  await expect(readFile(join(root, "stale-approval"))).rejects.toThrow();
});

test("permission rules recognize source aliases before bypass or hook approvals", async () => {
  let calls = 0;
  const tool: Tool = { name: "write", aliases: ["Write"], access: "write", description: "fixture", parameters: { type: "object", properties: {}, additionalProperties: false }, async execute() { calls++; return "unexpected"; } };
  const permissions = new Permissions("bypassPermissions", { rules: [{ tool: "Write", behavior: "deny" }] });
  const executor = new ToolExecutor({ permissions, hooks: [{ event: "PreToolUse", callback: () => ({ decision: "allow" }) }] });
  await expect(executor.execute(tool, {})).rejects.toThrow("deny rule");
  expect(calls).toBe(0);
});

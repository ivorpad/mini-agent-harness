import { afterAll, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { connectMcpTools } from "../tools/mcp-tools.ts";
const root = await mkdtemp(join(tmpdir(), "harness-mcp-"));
afterAll(() => rm(root, { recursive: true, force: true }));
const fixture = resolve(import.meta.dir, "fixtures/mcp-server.ts");
const config = (mode: string, pidPath: string) => ({ command: process.execPath, args: [fixture, mode, pidPath], timeoutMs: 1000 });
const gone = (pid: number) => { try { process.kill(pid, 0); return false; } catch { return true; } };
async function waitFile(path: string): Promise<string> {
  for (let i = 0; i < 100; i++) { try { return await readFile(path, "utf8"); } catch { await Bun.sleep(5); } }
  throw new Error("Fixture file was not created");
}

test("MCP SDK discovery and real calls preserve identities, errors, bounds and explicit environment", async () => {
  const pidPath = join(root, "normal.pid");
  process.env.HARNESS_AMBIENT_TEST_SECRET = "fixture-only-value";
  const connection = await connectMcpTools({ cwd: root, servers: { fixture: { ...config("normal", pidPath), env: { EXPLICIT_TEST: "chosen" } } } });
  try {
    expect(connection.tools).toHaveLength(3);
    expect(new Set(connection.tools.map(tool => tool.name)).size).toBe(3);
    expect(connection.tools.filter(tool => tool.name.startsWith("mcp__fixture__a_b_")).length).toBe(2);
    const echo = connection.tools.find(tool => tool.aliases?.includes("fixture/echo"))!;
    expect(JSON.parse(await echo.execute({ text: "hello" })).content).toEqual([{ type: "text", text: "hello" }]);
    const env = JSON.parse(JSON.parse(await echo.execute({ text: "env" })).content[0].text);
    expect(env).toEqual({ ambient: null, explicit: "chosen" });
    await expect(echo.execute({ text: "error" })).rejects.toThrow('"isError":true');
    const long = JSON.parse(await echo.execute({ text: "long" }));
    expect(long.truncated).toBe(true);
    expect(long.content[0].text).toHaveLength(64_000);
    expect(long.content[1]).toEqual({ type: "resource_link", omitted: true });
  } finally { delete process.env.HARNESS_AMBIENT_TEST_SECRET; await connection.close(); }
  expect(gone(Number(await readFile(pidPath, "utf8")))).toBe(true);
  await connection.close();
});

test("failed discovery cleans up already connected and failing servers", async () => {
  const first = join(root, "first.pid"), second = join(root, "second.pid");
  await expect(connectMcpTools({ cwd: root, servers: { first: config("normal", first), second: config("cycle", second) } })).rejects.toThrow();
  expect(gone(Number(await readFile(first, "utf8")))).toBe(true);
  expect(gone(Number(await readFile(second, "utf8")))).toBe(true);
});

test("cancelling a live MCP call terminates its owned server and child process", async () => {
  const pidPath = join(root, "cancel.pid");
  const connection = await connectMcpTools({ cwd: root, servers: { fixture: config("normal", pidPath) } });
  try {
    const controller = new AbortController();
    const pending = connection.tools.find(tool => tool.aliases?.includes("fixture/echo"))!.execute({ text: "child" }, { signal: controller.signal });
    const child = Number(await waitFile(pidPath + ".child"));
    controller.abort(new Error("cancel fixture"));
    await expect(pending).rejects.toThrow();
    expect(gone(Number(await readFile(pidPath, "utf8")))).toBe(true);
    // A reaped parent may precede kernel reaping of the killed grandchild by a few ticks.
    for (let i = 0; i < 30 && !gone(child); i++) await Bun.sleep(5);
    expect(gone(child)).toBe(true);
  } finally { await connection.close(); }
});

test("aborting initialization closes a server that never answers its handshake", async () => {
  const pidPath = join(root, "handshake.pid");
  const controller = new AbortController();
  const pending = connectMcpTools({ cwd: root, signal: controller.signal, servers: { hang: config("hang", pidPath) } });
  const pid = Number(await waitFile(pidPath));
  controller.abort(new Error("stop handshake"));
  await expect(pending).rejects.toThrow();
  expect(gone(pid)).toBe(true);
});

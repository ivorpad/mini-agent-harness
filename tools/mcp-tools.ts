import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { ReadBuffer, serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { CallToolResultSchema, type JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import type { Tool } from "./tool.ts";
import type { JsonValue } from "../agent/messages.ts";

export interface McpServerConfig { command: string; args?: string[]; env?: Record<string, string>; timeoutMs?: number }
export interface McpToolsConnection { tools: Tool[]; close(): Promise<void> }
/** Retains a cleanup handle when an owned server could not be reaped. */
export class McpCleanupError extends AggregateError {
  constructor(errors: unknown[], message: string, readonly close: () => Promise<void>) { super(errors, message); }
}
const MAX_MESSAGE = 1024 * 1024;
const MAX_TEXT = 64_000;

/** SDK framing with an owned Unix process group. Server executables run outside the tool sandbox. */
class OwnedStdioTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: Transport["onmessage"];
  private child?: ChildProcessWithoutNullStreams;
  private stopped?: Promise<void>;
  private closing?: Promise<void>;
  private buffer = new ReadBuffer({ maxBufferSize: MAX_MESSAGE });
  constructor(private config: McpServerConfig, private cwd: string) {}
  async start(): Promise<void> {
    if (this.child || this.stopped) throw new Error("MCP transport already started");
    const child = spawn(this.config.command, this.config.args ?? [], { cwd: this.cwd,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", ...this.config.env }, detached: true, stdio: ["pipe", "pipe", "pipe"] });
    this.child = child;
    this.stopped = new Promise(resolve => child.once("close", () => { this.child = undefined; this.buffer.clear(); this.onclose?.(); resolve(); }));
    child.stderr.resume(); // Drain diagnostics, without persisting server output or credential-bearing messages.
    child.stdout.on("data", (chunk: Buffer) => {
      try { this.buffer.append(chunk); let message; while ((message = this.buffer.readMessage()) !== null) this.onmessage?.(message); }
      catch (error) { this.onerror?.(error instanceof Error ? error : new Error(String(error))); void this.close().catch(() => {}); }
    });
    child.stdin.on("error", error => this.onerror?.(error));
    // A server that exits while children retain its pipes still owns that process group.
    child.once("exit", () => this.killGroup(child));
    await new Promise<void>((resolve, reject) => { child.once("spawn", resolve); child.once("error", reject); });
  }
  private killGroup(child: ChildProcessWithoutNullStreams): void {
    if (!child.pid) return;
    try { process.kill(-child.pid, "SIGKILL"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") this.onerror?.(error as Error); }
  }
  async send(message: JSONRPCMessage): Promise<void> {
    const child = this.child;
    if (!child || this.closing) throw new Error("MCP server is closed");
    const text = serializeMessage(message);
    if (Buffer.byteLength(text) > MAX_MESSAGE) throw new Error("MCP request exceeds 1 MiB");
    await new Promise<void>((resolve, reject) => child.stdin.write(text, error => error ? reject(error) : resolve()));
  }
  async close(): Promise<void> {
    if (this.closing) return this.closing;
    if (!this.child) return;
    const child = this.child;
    this.closing = (async () => {
      this.killGroup(child);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([this.stopped, new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("MCP server cleanup did not finish; connection retains ownership")), 2000);
        })]);
      } finally { clearTimeout(timer); }
    })();
    try { await this.closing; } catch (error) { this.closing = undefined; throw error; }
  }
}

export async function connectMcpTools(options: {
  servers: Record<string, McpServerConfig>;
  cwd: string;
  signal?: AbortSignal;
}): Promise<McpToolsConnection> {
  if (process.platform === "win32") throw new Error("This MCP process-group adapter currently supports Unix hosts only");
  const names = Object.keys(options.servers);
  if (names.length > 16) throw new Error("At most 16 MCP servers can be connected");
  for (const [name, config] of Object.entries(options.servers)) {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(name)) throw new Error(`Invalid MCP server name: ${name}`);
    if (!config.command || config.command.includes("\0")) throw new Error(`MCP server ${name} needs an executable`);
    if (config.timeoutMs !== undefined && (!Number.isFinite(config.timeoutMs) || config.timeoutMs <= 0)) throw new Error("MCP timeout must be positive");
  }
  const owned: { client: Client; transport: OwnedStdioTransport; closed: boolean; close(): Promise<void> }[] = [];
  const tools: Tool[] = [];
  let closing: Promise<void> | undefined;
  const close = async () => {
    if (closing) return closing;
    closing = (async () => {
      const results = await Promise.allSettled(owned.map(server => server.close()));
      const failures = results.filter((value): value is PromiseRejectedResult => value.status === "rejected");
      if (failures.length) throw new McpCleanupError(failures.map(value => value.reason), "MCP cleanup incomplete", close);
      options.signal?.removeEventListener("abort", abortAll);
    })();
    try { await closing; } catch (error) { closing = undefined; throw error; }
  };
  const abortAll = () => { void close().catch(() => {}); };
  options.signal?.addEventListener("abort", abortAll, { once: true });
  try {
    for (const [serverName, config] of Object.entries(options.servers)) {
      options.signal?.throwIfAborted();
      const transport = new OwnedStdioTransport(config, options.cwd);
      const client = new Client({ name: "mini-agent-harness", version: "1.0.0" }, { capabilities: {} });
      const server = { client, transport, closed: false, async close() {
        // Keep ownership until transport finalization succeeds, even if SDK protocol closure fails.
        await transport.close(); this.closed = true; await client.close();
      } };
      owned.push(server);
      const timeout = config.timeoutMs ?? 30_000;
      await client.connect(transport, { signal: options.signal, timeout });
      let cursor: string | undefined;
      const cursors = new Set<string>();
      const advertised: Awaited<ReturnType<Client["listTools"]>>["tools"] = [];
      for (let page = 0; ; page++) {
        if (page >= 10) throw new Error(`MCP ${serverName} tools/list exceeds 10 pages`);
        const result = await client.listTools(cursor ? { cursor } : {}, { signal: options.signal, timeout });
        advertised.push(...result.tools);
        if (advertised.length > 256) throw new Error(`MCP ${serverName} advertises more than 256 tools`);
        cursor = result.nextCursor;
        if (!cursor) break;
        if (cursors.has(cursor)) throw new Error(`MCP ${serverName} repeats a tools/list cursor`);
        cursors.add(cursor);
      }
      const normalize = (name: string) => name.replace(/[^A-Za-z0-9_]/g, "_");
      const collisions = new Map<string, number>();
      const originals = new Set<string>();
      for (const tool of advertised) {
        if (originals.has(tool.name)) throw new Error(`MCP ${serverName} repeats a tool name`);
        originals.add(tool.name);
        const base = normalize(tool.name);
        collisions.set(base, (collisions.get(base) ?? 0) + 1);
      }
      for (const definition of advertised) {
        if (JSON.stringify(definition).length > 65_536) throw new Error(`MCP ${serverName} tool schema/description exceeds 64 KiB`);
        const toolName = definition.name;
        const base = normalize(toolName);
        const suffix = collisions.get(base)! > 1 ? `_${createHash("sha256").update(toolName).digest("hex").slice(0, 12)}` : "";
        const fullName = `mcp__${serverName}__${base}${suffix}`;
        const name = fullName.length > 64 ? `${fullName.slice(0, 48)}_${createHash("sha256").update(fullName).digest("hex").slice(0, 12)}` : fullName;
        tools.push({ name, aliases: [`${serverName}/${toolName}`], description: definition.description ?? `Call ${toolName} on ${serverName}`,
          parameters: definition.inputSchema as Record<string, JsonValue>, access: "execute",
          // Server-provided readOnly annotations are untrusted hints, not approval authority.
          async execute(args, context) {
            if (server.closed || closing) throw new Error(`MCP server ${serverName} is closed`);
            const signal = context?.signal && options.signal ? AbortSignal.any([context.signal, options.signal]) : context?.signal ?? options.signal;
            signal?.throwIfAborted();
            try {
              const response = CallToolResultSchema.parse(await client.callTool({ name: toolName, arguments: args },
                CallToolResultSchema, { signal, timeout, maxTotalTimeout: timeout }));
              let remaining = MAX_TEXT;
              let truncated = response.content.length > 128;
              const content = response.content.slice(0, 128).map(part => {
                if (part.type !== "text") return { type: part.type, omitted: true };
                const text = part.text as string;
                const selected = text.slice(0, remaining);
                if (selected.length < text.length) truncated = true;
                remaining -= selected.length;
                return { type: "text", text: selected };
              });
              const output = JSON.stringify({ server: serverName, tool: toolName, content, isError: response.isError === true, truncated,
                ...(response.structuredContent !== undefined ? { structuredContentOmitted: true } : {}) });
              if (response.isError) throw new McpToolError(output);
              return output;
            } catch (error) {
              if (!(error instanceof McpToolError)) {
                try { await server.close(); } catch (cleanup) { throw new McpCleanupError([error, cleanup], `MCP ${serverName} request and cleanup failed`, close); }
              }
              throw error;
            }
          } });
      }
    }
    options.signal?.throwIfAborted();
    return { tools, close };
  } catch (error) {
    try { await close(); } catch (cleanup) { throw new McpCleanupError([error, cleanup], "MCP connection and cleanup failed", close); }
    throw error;
  }
}
class McpToolError extends Error {}

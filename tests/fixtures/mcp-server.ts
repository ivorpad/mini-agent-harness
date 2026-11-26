// Local SDK protocol fixture. Never connects to an external account or service.
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const [mode, pidPath] = process.argv.slice(2);
if (pidPath) writeFileSync(pidPath, String(process.pid));
if (mode === "hang") { process.stdin.resume(); setInterval(() => {}, 1000); }
else {
  const server = new Server({ name: "local-test-fixture", version: "1" }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [
    { name: "echo", description: "Echo fixture text", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } },
    { name: "a-b", inputSchema: { type: "object" } }, { name: "a_b", inputSchema: { type: "object" } },
  ], ...(mode === "cycle" ? { nextCursor: "same" } : {}) }));
  server.setRequestHandler(CallToolRequestSchema, async request => {
    const text = request.params.arguments?.text;
    if (text === "child") {
      const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: ["ignore", "inherit", "inherit"] });
      writeFileSync(pidPath! + ".child", String(child.pid));
      await new Promise(() => {});
    }
    if (text === "env") return { content: [{ type: "text", text: JSON.stringify({ ambient: process.env.HARNESS_AMBIENT_TEST_SECRET ?? null, explicit: process.env.EXPLICIT_TEST ?? null }) }] };
    if (text === "long") return { content: [{ type: "text", text: "x".repeat(80_000) }, { type: "resource_link", name: "x", uri: "test://fixture" }] };
    return { content: [{ type: "text", text: String(text ?? request.params.name) }], isError: text === "error" };
  });
  await server.connect(new StdioServerTransport());
}

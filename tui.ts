import { createCliRenderer } from "@opentui/core";
import { createSession } from "./index.ts";
import { HarnessUI } from "./ui/harness-ui.ts";

const args = process.argv.slice(2);
if (args.length && (args[0] !== "--resume" || args.length !== 2)) throw new Error("Usage: bun run start [--resume <session file>]");
const session = await createSession(process.cwd(), { sessionFile: args[1] });
const renderer = await createCliRenderer({ exitOnCtrlC: false, backgroundColor: "#171715" });
renderer.setTerminalTitle("Mini Harness");
const ui = new HarnessUI(renderer, session);
let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  ui.dispose();
  await session.waitForIdle();
  try { await session.close(); }
  catch (error) { console.error("Session cleanup failed:", error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
  finally { renderer.destroy(); }
}
renderer.keyInput.on("keypress", key => { if (key.ctrl && key.name === "c") void shutdown(); });
process.on("SIGTERM", () => { void shutdown(); });
process.on("SIGINT", () => { void shutdown(); });

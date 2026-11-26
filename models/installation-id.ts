import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Pi's direct OpenAI login requires a stable ID for this app installation.
// This separate file leaves Pi's own settings and installation identity intact.
export function getInstallationId(agentDir: string): string {
  mkdirSync(agentDir, { recursive: true, mode: 0o700 });
  const path = join(agentDir, "mini-harness-device-id");
  try { writeFileSync(path, randomUUID() + "\n", { flag: "wx", mode: 0o600 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  const id = readFileSync(path, "utf8").trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    throw new Error("Invalid mini-harness installation ID. Preserve this file and repair it before logging in.");
  }
  return id;
}

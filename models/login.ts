import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import type { AuthInteraction } from "@earendil-works/pi-ai";
import { ModelRuntime } from "./model-runtime.ts";

export function terminalAuth(): { interaction: AuthInteraction; close(): void } {
  if (!process.stdin.isTTY) throw new Error("Login requires an interactive terminal");
  let secret = false;
  const output = new Writable({ write(chunk, _encoding, callback) {
    if (!secret) process.stderr.write(chunk);
    callback();
  } });
  const readline = createInterface({ input: process.stdin, output, terminal: true });
  const controller = new AbortController();
  readline.on("SIGINT", () => { controller.abort(new Error("Login cancelled")); readline.close(); });
  return {
    interaction: {
      signal: controller.signal,
      async prompt(prompt) {
        process.stderr.write(prompt.message + "\n");
        if (prompt.type === "select") for (const option of prompt.options) process.stderr.write(`  ${option.id}: ${option.label}\n`);
        secret = prompt.type === "secret" || prompt.type === "manual_code";
        try {
          const signal = prompt.signal ? AbortSignal.any([controller.signal, prompt.signal]) : controller.signal;
          const answer = await readline.question(secret ? "" : "> ", { signal });
          if (secret) process.stderr.write("\n");
          if (prompt.type === "select" && !prompt.options.some(option => option.id === answer)) throw new Error("Unknown selection");
          return answer;
        } finally { secret = false; }
      },
      notify(event) {
        if (event.type === "auth_url") process.stderr.write(`Open this URL to sign in:\n${event.url}\n${event.instructions ?? ""}\n`);
        else if (event.type === "device_code") process.stderr.write(`Open ${event.verificationUri} and enter ${event.userCode}\n`);
        else {
          process.stderr.write(event.message + "\n");
          if (event.type === "info") for (const link of event.links ?? []) process.stderr.write(`${link.label ?? "More info"}: ${link.url}\n`);
        }
      },
    },
    close() { controller.abort(); readline.close(); },
  };
}

export async function loginInTerminal(runtime: ModelRuntime, provider: string, type: "oauth" | "api_key" = "oauth") {
  const terminal = terminalAuth();
  try { await runtime.login(provider, type, terminal.interaction); }
  finally { terminal.close(); }
}

if (import.meta.main) {
  try {
    const runtime = await ModelRuntime.create();
    const [provider, type = "oauth"] = process.argv.slice(2);
    if (!provider) {
      console.log("Usage: bun run login <provider> [oauth|api_key]\nSaved credentials are shared with Pi.");
      console.log(runtime.getProviders().filter(provider => provider.auth.oauth || provider.auth.apiKey?.login)
        .map(provider => provider.id).join("\n"));
    } else {
      if (type !== "oauth" && type !== "api_key") throw new Error("Choose oauth or api_key");
      await loginInTerminal(runtime, provider, type);
      console.log(`Signed in to ${provider}. Credentials are stored by Pi.`);
    }
  } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
}

import { ModelRuntime } from "./models/model-runtime.ts";
import { createAgentSession, type AgentSession } from "./agent/agent-session.ts";
import { loadConfig, modelId } from "./harness-config.ts";
import { runCommand } from "./agent/commands.ts";
import { terminalAuth } from "./models/login.ts";
import { createInterface } from "node:readline/promises";
import type { AuthInteraction } from "@earendil-works/pi-ai";

export async function createSession(cwd = process.cwd(), startup: { sessionFile?: string } = {}): Promise<AgentSession> {
  const modelRuntime = await ModelRuntime.create();
  const config = await loadConfig(cwd);
  const saved = await modelRuntime.authStatus();
  const defaultModel = saved.some(item => item.providerId === "openai") || process.env.OPENAI_API_KEY
    ? "openai/gpt-6.1-sol" : saved.some(item => item.providerId === "openai-codex")
      ? "openai-codex/gpt-6.1-sol" : "openai/gpt-6.1-sol";
  const model = modelRuntime.getModel(...modelId(process.env.MINI_HARNESS_MODEL ?? config.model ?? defaultModel));
  const { session } = await createAgentSession({
    cwd,
    modelRuntime,
    model,
    selectedTools: config.tools,
    skills: config.skills,
    skillPaths: config.skillPaths,
    promptPaths: config.promptPaths,
    systemPrompt: config.systemPrompt,
    appendSystemPrompt: config.appendSystemPrompt,
    thinkingLevel: config.thinkingLevel,
    maxRounds: config.maxRounds,
    permissionMode: config.permissionMode,
    compactThreshold: config.compactThreshold,
    hooks: config.hooks, permissionRules: config.permissionRules, instructionMode: config.instructionMode,
    memoryDirectory: config.memoryDirectory, sessionFile: startup.sessionFile ?? config.sessionFile,
    fallbackModels: config.fallbackModels?.map(name => modelRuntime.getModel(...modelId(name))),
    promptOptions: { profile: config.promptProfile, outputStyle: config.outputStyle, gates: config.promptGates },
    mcpServers: config.mcpServers,
  });
  for (const diagnostic of session.resources?.diagnostics ?? []) console.error(`Resource warning: ${diagnostic}`);
  return session;
}

export async function main(input: string, session: AgentSession, interaction?: AuthInteraction) {
  const command = await runCommand(input, session, interaction);
  if (command !== undefined) return { role: "assistant" as const, content: command };
  return session.prompt(input);
}

if (import.meta.main) {
  let closeAuth: (() => void) | undefined;
  let session: AgentSession | undefined;
  const cancel = () => session?.abort();
  try {
    const args = process.argv.slice(2);
    if (args[0] === "--resume" && (!args[1] || args[1].startsWith("--"))) throw new Error("Use --resume <session file>");
    const resumed = args[0] === "--resume" ? args.splice(0, 2)[1] : undefined;
    const input = args.join(" ");
    if (!input.trim()) {
      console.log('Usage: bun run agent "your request" or bun run agent /help');
    } else {
      session = await createSession(process.cwd(), { sessionFile: resumed });
      process.on("SIGINT", cancel);
      let streamed = false;
      session.subscribe(event => {
        if (event.type === "text_delta") { streamed = true; process.stdout.write(event.text); }
      });
      const auth = /^\/login\s+\S+/.test(input) ? terminalAuth() : undefined;
      closeAuth = auth?.close;
      if (!auth && process.stdin.isTTY) {
        const terminal = createInterface({ input: process.stdin, output: process.stderr });
        terminal.on("SIGINT", cancel);
        session.setInteraction({
          async confirm(request) {
            process.stderr.write(`\nAllow ${request.tool}?\n${JSON.stringify(request.arguments, null, 2)}\n`);
            return (await terminal.question("Allow once? [y/N] ", { signal: request.signal })).trim().toLowerCase() === "y";
          },
          async ask(request) {
            process.stderr.write(`\n${request.question}\n${request.options.join(" / ")}\n`);
            return terminal.question("> ", { signal: request.signal });
          },
        });
        closeAuth = () => terminal.close();
      }
      const result = await main(input, session, auth?.interaction);
      if (!streamed) process.stdout.write(result.content);
    }
    process.stdout.write("\n");
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  } finally {
    closeAuth?.();
    try { await session?.close(); } catch (error) { console.error("Session cleanup failed:", error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
    process.removeListener("SIGINT", cancel);
  }
}

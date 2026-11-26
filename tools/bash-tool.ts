import { resolve } from "node:path";
import { spawn } from "node:child_process";
import { prepareSandbox } from "./bash-sandbox.ts";
import type { JsonValue } from "../agent/messages.ts";
import type { Tool } from "./tool.ts";
import { renderExtractedPrompt } from "../agent/extracted-prompts.ts";

export interface BashToolOptions {
  root: string;
  env?: Record<string, string>;
  exec?: { cwd?: string; env?: Record<string, string>; stdin?: string; replaceEnv?: boolean };
  timeoutSeconds?: number;
  sandbox?: { denyRead?: string[]; allowRead?: string[] };
}

export class BashTool implements Tool {
  readonly access = "execute" as const;
  readonly name = "bash";
  readonly aliases = ["Bash"];
  readonly description = [
    renderExtractedPrompt("prompt_d14b17897683fcdb475ce158"),
    renderExtractedPrompt("prompt_17419a03dcb98a137938f992", { Se: "`find`, `grep`, `cat`, `head`, `tail`, `sed`, `awk`, or `echo`" }),
    renderExtractedPrompt("prompt_4b9b36fa30bcdde46692ee61"),
    renderExtractedPrompt("prompt_9e9aee5cbba834e1ff831057"),
    "Run installed programs in a real bash shell under an OS sandbox (Seatbelt on macOS, bubblewrap on Linux). Use real filesystem paths. Writes are limited to the workspace, a private temporary directory and GitHub CLI configuration; home-directory reads allow workspace, runtime and GitHub authentication paths. Network access is limited to package registries and GitHub. gh can use existing authentication and GitHub APIs. Files persist, but shell state resets. timeout is in seconds and is capped by the configured tool limit. Returns JSON containing stdout, stderr and exitCode; inspect all three.",
  ].join("\n");
  readonly parameters = {
    type: "object",
    properties: {
      command: { type: "string", description: "Host bash command, for example bun test or bunx tsc --noEmit" },
      timeout: { type: "number", exclusiveMinimum: 0, description: "Positive timeout in seconds, capped by the configured tool limit" },
    },
    required: ["command"],
    additionalProperties: false,
  };
  private readonly options: BashToolOptions;

  constructor(options: BashToolOptions) {
    this.options = options;
  }

  async execute(arguments_: Record<string, JsonValue>, context?: { signal?: AbortSignal }): Promise<string> {
    context?.signal?.throwIfAborted();
    if (typeof arguments_.command !== "string") throw new Error("Bash requires a command string");
    const limit = this.options.timeoutSeconds ?? 30;
    const timeout = arguments_.timeout ?? limit;
    if (typeof timeout !== "number" || !Number.isFinite(timeout) || timeout <= 0
      || !Number.isFinite(limit) || limit <= 0) throw new Error("Invalid Bash timeout");
    const root = resolve(this.options.root);
    const exec = this.options.exec;
    const sandbox = await prepareSandbox(arguments_.command, root, exec?.cwd ?? ".", this.options.sandbox?.denyRead,
      this.options.sandbox?.allowRead);
    try {
      context?.signal?.throwIfAborted();
      const result = await new Promise<{ stdout: string; stderr: string; exitCode: number }>(resolveResult => {
        let stdout = "";
        let stderr = "";
        let timedOut = false;
        let truncated = false;
        const append = (previous: string, chunk: string) => {
          if (previous.length + chunk.length > 128_000) truncated = true;
          return (previous + chunk).slice(0, 128_000);
        };
        // Model-provider credentials belong to Pi, not to child shells. Explicit
        // caller-provided env remains available for deliberate tool configuration.
        const hostEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
          ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "TERM", "COLORTERM", "NO_COLOR", "FORCE_COLOR",
            "GH_CONFIG_DIR", "XDG_CONFIG_HOME", "HOMEBREW_PREFIX", "BUN_INSTALL", "TMPDIR"].includes(key) || key.startsWith("LC_")));
        const child = spawn("/bin/bash", ["-c", sandbox.command], {
          cwd: sandbox.cwd,
          env: { ...(exec?.replaceEnv ? {} : hostEnv), ...this.options.env, ...exec?.env,
            TMPDIR: sandbox.temporary, BUN_INSTALL_CACHE_DIR: sandbox.temporary,
            XDG_CACHE_HOME: sandbox.temporary },
          detached: true,
          stdio: ["pipe", "pipe", "pipe"],
        });
        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", chunk => { stdout = append(stdout, chunk); });
        child.stderr.on("data", chunk => { stderr = append(stderr, chunk); });
        const kill = () => {
          if (child.pid) { try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); } }
        };
        const onAbort = () => kill();
        context?.signal?.addEventListener("abort", onAbort, { once: true });
        if (context?.signal?.aborted) kill();
        const timer = setTimeout(() => {
          timedOut = true;
          // Kill the entire shell job, including test runners and their children.
          kill();
        }, Math.ceil(Math.min(timeout, limit) * 1000));
        child.on("error", error => {
          clearTimeout(timer);
          context?.signal?.removeEventListener("abort", onAbort);
          resolveResult({ stdout, stderr: `${stderr}${error.message}\n`, exitCode: 1 });
        });
        child.on("close", (code, signal) => {
          clearTimeout(timer);
          context?.signal?.removeEventListener("abort", onAbort);
          if (truncated) stderr += "Output truncated at 128,000 characters per stream.\n";
          if (timedOut) stderr += "Command timed out.\n";
          else if (signal) stderr += `Command terminated by ${signal}.\n`;
          resolveResult({ stdout, stderr, exitCode: timedOut ? 124 : code ?? 1 });
        });
        // A command may exit without consuming its input.
        child.stdin.on("error", () => {});
        child.stdin.end(exec?.stdin ?? "");
      });
      context?.signal?.throwIfAborted();
      return JSON.stringify(result);
    } finally {
      await sandbox.cleanup();
    }
  }
}

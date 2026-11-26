import { SandboxManager, type SandboxRuntimeConfig } from "@anthropic-ai/sandbox-runtime";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { mkdtemp, realpath, rm } from "node:fs/promises";

const network = {
  allowedDomains: ["npmjs.org", "*.npmjs.org", "registry.yarnpkg.com", "pypi.org", "*.pypi.org",
    "github.com", "*.github.com", "githubusercontent.com", "*.githubusercontent.com",
    "githubassets.com", "*.githubassets.com"],
  deniedDomains: [],
};
let initialization: Promise<void> | undefined;

export async function prepareSandbox(command: string, root: string, cwd: string, deniedReadPaths: string[] = [],
  allowedReadPaths: string[] = []) {
  const workspace = await realpath(root);
  const directory = await realpath(resolve(root, cwd));
  const offset = relative(workspace, directory);
  if (offset === ".." || offset.startsWith(`..${sep}`)) throw new Error("Bash working directory must be inside the workspace");
  if (process.platform !== "darwin" && process.platform !== "linux") {
    throw new Error("Bash sandbox requires macOS or Linux");
  }
  // SandboxManager owns process-wide proxies. Initialize once and pass filesystem
  // rules per command so different workspaces do not share write permissions.
  initialization ??= SandboxManager.initialize({ network,
    // GitHub CLI's Go TLS stack uses the macOS certificate trust service.
    enableWeakerNetworkIsolation: process.platform === "darwin",
    filesystem: { denyRead: [], allowWrite: [], denyWrite: [] },
  }, undefined, false);
  await initialization;
  if (!SandboxManager.isSandboxingEnabled()) throw new Error("Bash sandbox did not initialize");
  const temporary = await realpath(await mkdtemp(join(tmpdir(), "mini-harness-bash-")));
  const home = homedir();
  const githubConfig = resolve(process.env.GH_CONFIG_DIR ??
    join(process.env.XDG_CONFIG_HOME ?? join(home, ".config"), "gh"));
  const config: SandboxRuntimeConfig = {
    network,
    filesystem: {
      denyRead: [home, join(home, ".ssh"), join(home, ".aws"), join(home, ".gnupg"),
        join(home, ".pi/agent/auth.json"), join(home, ".codex/auth.json"), ...deniedReadPaths],
      allowRead: [workspace, temporary, dirname(process.execPath), join(home, ".bun/bin"), join(home, "Library/pnpm"), githubConfig,
        // gh retrieves its token through the user's macOS keychain.
        join(home, "Library/Keychains"), ...allowedReadPaths],
      allowWrite: [workspace, temporary, githubConfig],
      denyWrite: [join(workspace, ".env"), join(workspace, ".env.*")],
    },
  };
  try {
    const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
    // The runtime sets its own TMPDIR. Override it inside the sandbox for fixtures
    // and caches, and mark native sandbox tests as requiring a host test runner.
    const setup = `export TMPDIR=${quote(temporary)} BUN_INSTALL_CACHE_DIR=${quote(temporary)} XDG_CACHE_HOME=${quote(temporary)} MINI_HARNESS_SANDBOX=1\n`;
    const wrapped = await SandboxManager.wrapWithSandbox(setup + command, "/bin/bash", config);
    return { command: wrapped, cwd: directory, temporary,
      cleanup: () => rm(temporary, { recursive: true, force: true }) };
  } catch (error) {
    await rm(temporary, { recursive: true, force: true });
    throw error;
  }
}

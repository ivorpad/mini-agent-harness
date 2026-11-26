import { afterAll, expect, test } from "bun:test";
import { mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SandboxManager } from "@anthropic-ai/sandbox-runtime";
import { BashTool } from "../tools/bash-tool.ts";
import { buildSystemPrompt } from "../agent/system-prompt.ts";

const root = await realpath(await mkdtemp(join(tmpdir(), "host-bash-")));
// Seatbelt cannot be initialized from an already sandboxed test process.
const hostTest = test.skipIf(process.env.MINI_HARNESS_SANDBOX === "1");
afterAll(async () => { await SandboxManager.reset(); await rm(root, { recursive: true, force: true }); });
const bash = new BashTool({ root });
const run = async (command: string, timeout?: number) => JSON.parse(await bash.execute({ command, ...(timeout ? { timeout } : {}) }));

hostTest("host commands execute with real paths, pipes, stderr and exit codes", async () => {
  const result = await run("pwd && printf hello | tr a-z A-Z; printf problem >&2; exit 7");
  expect(result.stdout).toBe(`${root}\nHELLO`);
  expect(result.stderr).toBe("problem");
  expect(result.exitCode).toBe(7);
});

hostTest("bash launches the installed Bun test runner and standalone scripts", async () => {
  await writeFile(`${root}/fixture.test.ts`, 'import { test, expect } from "bun:test"; test("fixture", () => expect(2 + 2).toBe(4));');
  await writeFile(`${root}/fixture.ts`, 'console.log("script ran");');
  const result = await run("bun test fixture.test.ts && bun run fixture.ts");
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toContain("1 pass");
  expect(result.stdout).toContain("script ran");
});

hostTest("files persist but shell state resets", async () => {
  expect((await run("export FIXTURE_VAR=old; printf saved > result.txt")).exitCode).toBe(0);
  expect(await readFile(`${root}/result.txt`, "utf8")).toBe("saved");
  expect((await run('printf "%s" "${FIXTURE_VAR-unset}"')).stdout).toBe("unset");
});

hostTest("timeout kills shell children before they write", async () => {
  const result = await run("(sleep 0.3; touch late.txt) & wait", 0.05);
  expect(result.exitCode).toBe(124);
  expect(result.stderr).toContain("timed out");
  await new Promise(resolve => setTimeout(resolve, 400));
  expect(await Bun.file(`${root}/late.txt`).exists()).toBe(false);
});

test("system prompt includes workspace configuration and project instructions", async () => {
  const promptRoot = await mkdtemp(join(tmpdir(), "system-prompt-"));
  try {
    const withoutInstructions = await buildSystemPrompt({ root: promptRoot });
    expect(withoutInstructions).not.toContain("Project instructions from");

    await writeFile(`${promptRoot}/AGENTS.md`, "  Use the fixture project conventions.\n");
    const prompt = await buildSystemPrompt({
      root: promptRoot,
      exec: { cwd: "scripts" },
      timeoutSeconds: 12,
    });
    expect(prompt).toContain(promptRoot);
    expect(prompt).toContain("real host /bin/bash");
    expect(prompt).toContain("Seatbelt on macOS");
    expect(prompt).toContain("commands do not run");
    expect(prompt).not.toContain("just-bash");
    expect(prompt).toContain(`The bash tool starts in ${promptRoot}/scripts.`);
    expect(prompt).toContain("capped at 12 seconds");
    expect(prompt).toContain(`Project instructions from ${promptRoot}/AGENTS.md:\nUse the fixture project conventions.`);
  } finally {
    await rm(promptRoot, { recursive: true, force: true });
  }
});

hostTest("Seatbelt denies outside writes through absolute paths, traversal, symlinks and Bun", async () => {
  const outside = await mkdtemp(join(tmpdir(), "outside-bash-"));
  try {
    await writeFile(`${outside}/protected.txt`, "unchanged");
    await symlink(outside, `${root}/outside-link`);
    const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
    for (const target of [`${outside}/protected.txt`, `../${outside.split("/").at(-1)}/protected.txt`, "outside-link/protected.txt"]) {
      expect((await run(`printf changed > ${quote(target)}`)).exitCode).not.toBe(0);
    }
    expect((await run(`bun -e ${quote(`await Bun.write(${JSON.stringify(`${outside}/protected.txt`)}, "changed")`)}`)).exitCode).not.toBe(0);
    expect(await readFile(`${outside}/protected.txt`, "utf8")).toBe("unchanged");
    await writeFile(`${root}/.env`, "fixture");
    expect((await run("printf changed > .env")).exitCode).not.toBe(0);
    expect(await readFile(`${root}/.env`, "utf8")).toBe("fixture");
  } finally { await rm(outside, { recursive: true, force: true }); }
});

hostTest("commands never run when the sandbox is unavailable", async () => {
  const original = SandboxManager.isSandboxingEnabled;
  SandboxManager.isSandboxingEnabled = () => false;
  try {
    await expect(bash.execute({ command: "touch must-not-run" })).rejects.toThrow("did not initialize");
    expect(await Bun.file(`${root}/must-not-run`).exists()).toBe(false);
  } finally { SandboxManager.isSandboxingEnabled = original; }
});

hostTest("read restrictions protect fake credential files", async () => {
  const credentials = await mkdtemp(join(tmpdir(), "fake-credentials-"));
  try {
    await writeFile(`${credentials}/credential.txt`, "fixture-secret");
    const restricted = new BashTool({ root, sandbox: { denyRead: [credentials] } });
    const result = JSON.parse(await restricted.execute({ command: `cat '${credentials}/credential.txt'` }));
    expect(result.exitCode).not.toBe(0);
    expect(result.stdout).not.toContain("fixture-secret");
  } finally { await rm(credentials, { recursive: true, force: true }); }
});

hostTest("GitHub CLI configuration outside the workspace remains writable", async () => {
  const config = await realpath(await mkdtemp(join(tmpdir(), "github-config-")));
  const previous = process.env.GH_CONFIG_DIR;
  process.env.GH_CONFIG_DIR = config;
  try {
    await writeFile(join(config, "config.yml"), "fixture");
    const result = await run('cat "$GH_CONFIG_DIR/config.yml" && printf updated > "$GH_CONFIG_DIR/config.yml"');
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("fixture");
    expect(await readFile(join(config, "config.yml"), "utf8")).toBe("updated");
  } finally {
    if (previous === undefined) delete process.env.GH_CONFIG_DIR;
    else process.env.GH_CONFIG_DIR = previous;
    await rm(config, { recursive: true, force: true });
  }
});

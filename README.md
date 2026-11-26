# mini-agent-harness

I'm building this to develop a strong mental model of how coding agents like Claude Code and Codex work. I want to understand the code around the model by writing my own harness, starting with the smallest loop: send messages, run the tools the model asks for, feed back the results, repeat.

From there, I'm adding things as I want to understand them: sessions, context management, steering, permissions. Pi is a reference to learn from. I use Tracelight to pause execution, inspect real values and try small experiments. I want to be able to follow a request through the code and explain what happened.

This is a learning project. The point is to understand the decisions and trade-offs as I build it. I use coding agents to help investigate and explain things, but I want to stay involved in the code and choose what to tackle next.

A coding agent for learning how Claude Code-style orchestration works. It reads code, edits files, runs commands, asks questions, tracks tasks and delegates read-only investigations. The agent loop and terminal UI live here. Pi 1.3.0 supplies models, transports and authentication.

```sh
bun install
bun run start
```

Type `/login` to connect a provider, then `/model` to choose a model. Existing Pi credentials are reused from `~/.pi/agent/auth.json`; `PI_CODING_AGENT_DIR` selects another directory. `/logout` removes the shared Pi credential. Login input is excluded from conversation history. Direct OpenAI login uses a stable harness installation UUID stored beside Pi's credentials.

Type a coding request normally. The model chooses tools, consumes their results and continues until it replies or reaches the round limit. Tool calls appear as they stream. Escape cancels the request, including a pending approval or question. While it runs, Enter queues steering for the next model round; Alt+Enter queues a follow-up after the current task. Queue counts appear in the footer.

Type `/` for completion. Arrow keys navigate, Tab completes and Enter selects. `/tools` and `/skills` open searchable selections; Space toggles and Ctrl+S applies. Selected skills appear as `/name` and `/skill:name`. `/thinking` selects reasoning effort. Ctrl+K opens the context panel. Ctrl+C exits.

Permission modes control actual execution:

| Mode | Behavior |
|---|---|
| `default` | Read immediately; ask before each file mutation or shell command |
| `acceptEdits` | Allow file mutations; ask before shell commands |
| `plan` | Remove workspace mutation and shell tools; permit saving the session plan |
| `bypassPermissions` | Skip confirmations while retaining the OS sandbox |

Use `/permissions` to select a mode or Shift+Tab to cycle default, acceptEdits and plan. `/plan` toggles planning directly. The agent can request `enter_plan_mode`, inspect the code, save its plan through `write_plan`, and request `exit_plan_mode`. Entering and exiting through these tools requires user approval. A denied plan keeps mutation tools unavailable. Plan files belong to the session; the plan writer accepts no arbitrary path.

The tool registry includes `read`, `write`, `edit`, `ls`, `glob`, `grep`, `bash`, `skill`, `todo`, `ask_user`, `task`, `enter_plan_mode`, `write_plan` and `exit_plan_mode`. Tool arguments are schema-validated before authorization and execution. Recovered aliases such as `Read`, `Write`, `Edit`, `Bash`, `TodoWrite`, `Task` and `AskUserQuestion` resolve through the same selected registry. File tools accept recovered `file_path`, `old_string` and `new_string` arguments as well as the earlier local names. `edit` requires a unique match unless `replace_all` is set; existing files require a complete read before mutation and a changed file must be read again. File tools reject traversal and symlink escapes. Search requires `rg`.

`task` runs an Explore or Plan child with a separate conversation, the same Pi model and only the parent's selected read tools. Children have a 15-round limit, cannot run shells, mutate the workspace or launch nested agents, and stop when the parent is cancelled. Results include the child transcript path. These are sequential investigations, not background jobs. `todo` keeps the current session's task list; `/todos` shows it. `ask_user` waits for an actual terminal answer.

Shell and file tools share an OS sandbox: Seatbelt on macOS, bubblewrap on Linux. Initialization failures stop execution. Network access is restricted to the package registries and GitHub configured in `tools/bash-sandbox.ts`. Workspace `.env` files cannot be modified. Child processes receive an environment allowlist. Selected skill directories extend read access, not execution authority.

Skills are discovered through Pi from its standard locations, `~/.agents/skills`, `.agents/skills` and configured `skillPaths`. The initial context contains metadata within the recovered 1% context-budget estimate, with descriptions capped at 1,536 characters. Names remain available when descriptions do not fit. The `skill` tool loads instructions when needed. Skills marked `disable-model-invocation: true` require explicit invocation. Loading a skill does not execute scripts.

`/compact` summarizes the conversation using the extracted compaction instructions and saves a checkpoint beside the full JSONL transcript. Automatic compaction runs when projected history exceeds `compactThreshold` characters, default 240,000. This is a character budget, not a model token measurement. The current turn remains intact; an oversized current turn stops with an explanation. Compaction restores the plan, loaded skills, task state and up to five saved file-read results; these snapshots may be stale. Restoring a session also restores its checkpoint. Use `bun run start --resume .sessions/<id>.jsonl` or `bun run agent --resume .sessions/<id>.jsonl "Continue"` to resume. Older large tool results can be cleared separately once estimated savings reach 20,000 tokens; the five newest eligible calls remain intact and full results stay in the transcript.

Copy `.harness.example.json` to `.harness.json` for initial settings. Omitted tool or skill arrays select everything discovered; empty arrays select nothing. `/tools`, `/skills`, `/model` and `/permissions` change the current session. `MINI_HARNESS_MODEL=provider/model` overrides model selection. `systemPrompt` replaces the assembled instructions; `appendSystemPrompt` adds to them. Optional user templates load from Pi's prompt directories and configured `promptPaths`.

Project instructions follow ancestor CLAUDE.md discovery with an AGENTS.md fallback; `instructionMode` can select both or either format. Configure `memoryDirectory` inside the workspace to enable durable file-memory instructions. The memory index is `MEMORY.md`, reread when constructing requests, with its first 200 lines entering context. This local backend uses the same workspace file tools and sandbox.

Explicit `permissionRules` apply deny and ask decisions before eligible mode allowances. Configure `hooks` for session, prompt, pre/post-tool, permission, compaction, Stop and child lifecycle events. Hook rewrites are validated again. Stop continuation is capped at eight blocks. Command hooks are explicitly trusted host processes outside the workspace sandbox and receive JSON input on stdin. They must return the supported hook JSON envelope. Only configured hooks execute; project hook files are not automatically loaded.

Configured `mcpServers` launch local stdio servers, discover actual schemas and expose their tools through the permission pipeline. Servers receive PATH plus explicitly selected environment values. Calls have cancellation, output limits and owned process-group cleanup. HTTP transports, MCP OAuth and reconnect are not implemented. See [tool evidence](tools/runtime-evidence.md) for contracts and limits. `fallbackModels` supplies an explicit ordered Pi model fallback list; there is no hidden provider routing.

The recovered prompts are implementation inputs. [The archive](prompts/claude-code-2.1.301/README.md) preserves all 692 reviewed fragments, their expressions and provenance. Relevant fragments drive the coding system prompt, permissions, task tracking, plan workflow, Explore/Plan children and compaction. Alternate branches and prompts for unimplemented capabilities remain archived. Source-conditioned standard, lean and tagged assemblies, output styles and explicit prompt gates are selectable through config. Unknown private gates remain off. [The source map](docs/reconstruction-status.md) accounts for every recovered function and prompt, with hashes, source positions, local counterparts and unresolved dependencies. This reconstruction does not claim complete Claude Code parity.

```sh
bun run agent "Explain agent/agent-session.ts"
bun run agent /help
bun run check
bun run test
```

The CLI prompts for approvals when attached to a terminal. Without an interaction handler, operations requiring approval fail. Sessions are saved under `.sessions`; `createAgentSession({ sessionFile, ... })` opens an existing one. The source walkthrough is in [docs/harness.md](docs/harness.md).

Tests use Pi's simulated provider and real local sandbox operations. They exercise tool loops, permissions, planning, child agents, summaries, login callbacks and terminal navigation. They do not establish fresh account sign-in or live behavior of every provider. Background execution, built-in browser automation, remote memory and multi-agent teams are not implemented. Recovery guards, hooks and MCP are local counterparts; account rollout, upstream cache/storage protocols and cloud services remain unresolved.

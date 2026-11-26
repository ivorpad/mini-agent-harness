# Tool runtime reconstruction evidence

The permission and hook modules implement a selected subset of source recovered from Claude Code 2.1.301. They are independent runtime code, not the recovered implementation. Static evidence does not establish that gated upstream branches run for any particular account or platform.

The study archive is `/path/to/claude-code-studies/2.1.301`. Its manifest pins the original artifact to SHA-256 `1f04c69e1c24e4d0a716a863af0aad8fc64d49a499334c29701f073700276b99`. Module paths below are relative to `v301/modules`; binary ranges are zero-based and end-exclusive. `tools-permissions.md` and `tools-permissions-evidence.json` in that archive contain the fuller evidence map.

| Runtime behavior | Recovered evidence |
| --- | --- |
| Deny before bypass, protected asks, interaction/MCP ceilings, late allows | `hCn`, `chunk-996thspe.js:3055`, UTF-16 `3732677..3736181`, original bytes `207511984..207515488` |
| Hook approvals remain subject to deny/ask/safety checks | `Hbr`, `chunk-996thspe.js:2675`, bytes `206579707..206583582` |
| Hook result ranking deny above ask above allow | `pen`, `chunk-996thspe.js:1953`, bytes `205998791..206001420` |
| Managed hook ownership and approval identity | `chunk-996thspe.js:2079`, bytes `206227075..206228731` |
| Validate rewritten input before invoking a tool | `chunk-996thspe.js:320–323`, bytes `204551793..204553975`; execution wrapper at `2677–2684`, bytes `206621051..206645143` |
| Tool aliases and tool-owned metadata | `chunk-dxfmgtda.js:293`, bytes `200020527..200021297` |

`Permissions.evaluate` checks deny rules, tool permission checks, the harness plan restriction, ask rules and interaction ceilings, protected tool asks, eligible mode bypass, ordinary tool asks, allow rules, then its baseline access policy. Rules use whole-string `*` matching on tool names and explicitly named string arguments. This does not reproduce Claude's Bash parser, path rules, content-rule distinction, remote adjudication, or classifier branches. The harness plan restriction denies write/execute tools outright. Reads and session tools are allowed by its local default policy.

`ToolExecutor` validates schemas and tool semantics, runs PreToolUse, revalidates rewritten input without type coercion, evaluates permissions, optionally runs PermissionRequest, resolves remaining asks through the configured interaction, and invokes the tool. Protected asks survive hook approval. A later rewrite invalidates an earlier approval of a different input. PostToolUse can replace returned text; a post-execution denial cannot reverse side effects. PostToolUseFailure observes execution failures, not preflight denials or successful execution followed by a post-hook failure.

`Hooks` runs only explicit configuration. Managed hooks run first and result ranking preserves stronger decisions. Local command hooks are trusted user code executed outside the tool sandbox. They inherit the harness environment plus configured overrides; that environment is not recorded. Callbacks must cooperate with cancellation, and their settlement is awaited. Command hooks have a timeout, bounded output, and owned Unix process-group termination. The conservative default blocks hook errors unless `onFailure: "continue"` is configured. These are local choices, not claims of upstream failure-mode parity. Deferred, prompt/model, remote-managed, and account-memory-specific hooks are not reconstructed.

`connectMcpTools` is a new standards-backed stdio bridge using `@modelcontextprotocol/sdk` 1.32.1. It does real initialization, paginated tool discovery and calls. It is not evidence of Claude's exact MCP implementation. Servers are explicit trusted local executables outside the tool sandbox. They inherit only PATH and configured environment values. Every imported tool requires execute permission; server annotations do not grant permission. Canonical names are bounded and aliases preserve `server/originalToolName`. Limits cover servers, pagination, tool definitions, protocol frames and returned text. Non-text content and structured content are represented as omitted. Abort or transport failure closes the affected owned server process group; a tool-reported error remains a normal server response. Cleanup errors retain a callable retry handle. HTTP, OAuth, resources, prompts, reconnect and live list refresh are not implemented.

Verification uses real filesystem effects and local command hooks, plus a fixture server built with the installed MCP SDK. `bun test tests/tool-lifecycle.test.ts tests/mcp-tools.test.ts` passes 15 tests, including protected approvals, rewritten-input checks, actual MCP discovery/calls, ambient-secret exclusion, initialization rollback, and cancellation of a server with a child process. These tests do not verify remote services, external accounts, Windows, or upstream Claude runtime behavior.

## Workspace bindings and dynamic registry

The workspace tools accept upstream `file_path`, `old_string`, `new_string` and `replace_all` fields, with explicit legacy aliases. Grep implements its three output modes, context, line-number, case, matched-text, type, multiline, limit and offset fields. Glob supports a directory. The supported schemas omit upstream reserved engine fields and unsupported image/PDF/notebook behavior. Bash binds compatible fragments from `u0o`; its timeout remains in seconds for this harness. Write and Grep render extracted descriptions with explicit local tool bindings. Read, Edit, Glob and Skill describe the implemented subset. Skill reads instructions; it does not reproduce upstream argument expansion or forked skill execution.

| Binding or guard | Module line; UTF-16 range | Original binary byte range |
| --- | --- | --- |
| Edit schema `pge` | `chunk-996thspe.js:696`; `1280130..1280530` | `205059437..205059837` |
| Write schema `$1t` | `chunk-996thspe.js:696`; `1282631..1282880` | `205061938..205062187` |
| Write read-state guard | `chunk-996thspe.js:696`; `1288000..1289500` | `205067307..205068807` |
| Glob schema `n$o` | `chunk-996thspe.js:704`; `1310910..1311300` | `205090217..205090607` |
| Grep schema `c$o` | `chunk-996thspe.js:706`; `1316370..1318350` | `205095677..205097657` |
| Edit description `Sos` | `chunk-996thspe.js:3523`; `4570128..4570670` | `208349435..208349977` |
| Edit read-state and stale recovery | `chunk-996thspe.js:3535`; `4577780..4579600` | `208357087..208358907` |
| Glob description `aCo` | `chunk-dxfmgtda.js:218`; `127899..128390` | `199989985..199990476` |
| Registry `RN`/`Fzt` | `chunk-zkxzg3nt.js:507`; `157000..158180` | `212440101..212441281` |

The file worker checks a session-local SHA-256 baseline immediately before modifying an existing file. Missing or stale observations fail before writing. Complete reads from line 1 establish a baseline, and partial/truncated reads clear it. New files can be created without a prior read. Successful writes update their baseline. This is stricter than upstream's gated stale-edit recovery and does not reproduce its write serialization or atomic path machinery; another writer can still race the final check. The worker bounds serialized JSON before Bash capture, so representation expansion does not turn a truncated record into invalid JSON.

`ToolRegistry` reconstructs dynamic collection, filtering, sorting, first-name deduplication and first-owner name/alias lookup. Builtins precede machine/session MCP tools. Sources can be functions, and enabled/advertisement predicates rerun for each pool. A caller can pass the advertised pool into lookup so execution resolves the same contracts. Simple/REPL/coordinator, remote policy and dynamic classifier filters remain outside this subset. The connected MCP tools already carry their discovered schemas; there is no discovery refresh API.

The expanded verification command is `bun test tests/workspace-parity.test.ts tests/tool-registry.test.ts tests/tool-lifecycle.test.ts tests/mcp-tools.test.ts`: 22 passing tests. `bun run check` passes. Workspace tests execute through the real host sandbox and cover stale writes, canonical and legacy bindings, duplicate replacement, partial reads, serialized expansion, Grep modes and Glob directory selection.

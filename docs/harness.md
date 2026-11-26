# Follow a coding request

`index.ts` loads configuration and creates the Pi model runtime. `ui/harness-ui.ts` owns terminal focus, command completion, login callbacks, tool approvals and user questions. Ordinary input reaches `AgentSession.prompt`.

```mermaid
flowchart TD
  Input[User request] --> Expand[Load explicit skill or user template]
  Expand --> Save[Append user message to JSONL]
  Save --> Context[Project history and compact if needed]
  Context --> Pi[Pi model request with selected tool schemas]
  Pi --> Reply[Persist native assistant message]
  Reply --> Calls{Tool calls?}
  Calls -->|No| Done[Return reply]
  Calls -->|Yes| Validate[Check selection and validate arguments]
  Validate --> Permission[Enforce permission mode and approval]
  Permission --> Execute[Execute tool and persist result]
  Execute --> Context
```

This describes source control flow. Model behavior in automated tests is simulated.

| Source | Responsibility |
|---|---|
| `agent/agent-session.ts` | Turn/round state, queued input, recovery guards, hooks, child ownership and compaction |
| `tools/tool-executor.ts` | Schema/semantic validation, hook rewrites, permission decisions and post-tool results |
| `tools/tool-registry.ts` | Conditional tool pools, deduplication and first-owner alias lookup |
| `tools/mcp-tools.ts` | SDK discovery/calls and owned stdio process groups |
| `agent/permissions.ts` | Permission modes and approval boundary |
| `tools/workspace-tools.ts` | Sandboxed file operations and skill loading |
| `tools/bash-tool.ts` | Supervised shell execution, bounded output and timeout |
| `tools/agent-tools.ts` | Task tracking, questions, delegation and plan tool contracts |
| `agent/prompt-reconstruction.ts` | Source fragments and bindings for normal coding instructions |
| `agent/runtime-prompts.ts` | Compaction, planning, child-agent and task-tool instructions |
| `agent/extracted-prompts.ts` | Digest verification and literal expression substitution |
| `agent/resources.ts` | Pi skill discovery and optional user templates |
| `models/model-runtime.ts` | Pi model/auth runtime adapter |
| `models/pi-provider.ts` | Provider-native message conversion and streaming |

Permission enforcement is separate from prompt text. Plan mode filters the advertised schemas and execution lookup. Default mode asks before writes and shell commands. The model cannot exit plan mode through its tool without user approval. `write_plan` owns a fixed session path and cannot edit project files.

Child investigations receive their own system instructions and user task, without the parent's conversation. They inherit only selected read tools. The parent waits for the child result; abort propagates to its model request and tools. Both conversations retain their own transcripts. Child paths follow the recovered `<session-id>/subagents/agent-<id>.jsonl` convention under the local project transcript directory. A failed or cancelled child still runs cleanup and child-stop finalization. Skill loading state belongs to each conversation.

Compaction sends projected history to Pi with the extracted summary instructions and no tools. A nonempty summary replaces only the next request's older history. The checkpoint records a message boundary and is validated against pending tool calls. The complete transcript remains available. A continuation checkpoint also carries loaded skills, task state, the plan and up to five saved read results. File snapshots are marked potentially stale. `RequestContext.microcompact` independently clears older eligible tool bodies with original-transcript references when estimated savings reach 20,000 tokens, keeping five recent calls. Subsequent compaction includes the earlier summary and newer turns. `compactThreshold` measures serialized characters and should not be read as a provider token limit.

Native assistant blocks preserve reasoning and signatures. Saved tool results retain call IDs and error status. After cancellation, every tool call in a completed assistant batch receives a result so the next request can replay the conversation.

Pi's installed `dist/core/model-runtime.js` owns configured model lookup, request-time auth and login/logout. `dist/core/auth-storage.js` owns file locking and serialized credential refresh. `dist/core/skills.js` owns skill discovery. The harness uses their public interfaces; it does not copy provider OAuth implementations into its agent loop. `openai` and `openai-codex` retain separate credentials.

Run `bun run check` and `bun run test`. `tests/coding-runtime.test.ts` checks approvals against real local file effects, plan approval, question answers, child isolation and checkpoint restoration using Pi's simulated provider. `tests/harness-ui.ts` drives terminal keys through slash navigation, skill selection, login callbacks, approval/denial, free-text answers and cancellation. Other suites cover native message replay, sandbox escapes, streaming and context editing. Fresh interactive sign-in and Linux sandbox behavior require separate verification.

The source loop has separate recovery guards. This port retries an empty visible response once, malformed tool-use-without-calls once and output-limit continuations up to three times. The exact recovery message strings come from the recovered `chunk-b39hwker.js` declarations. Model fallback is an explicitly configured list through Pi, rather than upstream private provider/model decisions. Stop hooks may request more work up to eight times. Steering drains at one owning loop boundary, while follow-ups wait until the current task reaches Stop.

`tests/loop-lifecycle.test.ts` exercises these transitions through the real Pi adapter with simulated replies. `tests/runtime-config.test.ts` connects a real local MCP fixture through session permissions and verifies cleanup after normal completion and failed setup. `tests/tool-lifecycle.test.ts` checks rewrite validation, deny/ask precedence, post/failure hooks and cancellation. Source integrity tests verify inert derivatives and mappings, not runtime parity. Regenerate the map after implementation changes using the command in [reconstruction-status.md](reconstruction-status.md), then run checks.

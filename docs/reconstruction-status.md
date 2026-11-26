# Source reconstruction status

This report compares the recovered Claude Code 2.1.301 reading derivatives with the local harness. It records source observations, local counterparts and gaps. It does not claim a literal reproduction of Claude Code.

The source executable has SHA-256 `1f04c69e1c24e4d0a716a863af0aad8fc64d49a499334c29701f073700276b99`. All 263 recovered readable files and 23 additional original-source selections are preserved under [reconstruction/claude-code-2.1.301/sources](../reconstruction/claude-code-2.1.301/sources) as inert `.txt`. The original reading manifest, catalog and naming maps are retained with SHA-256 digests. Captured JavaScript is parsed for inventory, never imported or evaluated.

The inventory contains 17 selected core functions, 256 readable prompt definitions and 418 function nodes across preserved selections, including nested and anonymous functions. Overlapping selections can describe the same original function; this is not a count of distinct executable functions. Some prompt definitions are literal/array/object selections rather than executable functions. All 692 prompt records and 268 original catalog selections retain their identities and source coordinates.

| Unit | Implemented | Partial | Unresolved |
|---|---:|---:|---:|
| Core functions | 0 | 15 | 2 |
| Every recovered function node | 0 | 58 | 360 |
| Prompt fragments | 0 | 181 | 511 |

“Partial” means a local counterpart or fragment reference exists. It does not establish upstream branch equivalence. “Unresolved” means static preservation without a reviewed runtime mapping. No unit is marked implemented merely because its text can be rendered.

[manifest.json](../reconstruction/claude-code-2.1.301/manifest.json) lists every recovered function with its readable source positions, containing selection and inferred name. [mapping.json](../reconstruction/claude-code-2.1.301/mapping.json) maps every function and prompt, records gates and unresolved expressions, and pins inspected runtime files by digest. [dependencies.json](../reconstruction/claude-code-2.1.301/dependencies.json) records unbound identifiers and occurrence locations. Its 926 distinct omitted-binding names are derivative-local names, not globally unique original functions.

The core source counterparts and their specific gaps are listed below.

| Original | Local counterpart | Status and gap |
|---|---|---|
| Bsr | `agent/system-prompt.ts` / `buildSystemPrompt` | partial: Builds local project/resource context; full upstream TT/iV/dms context separation, cache and session/storage semantics remain incomplete. |
| hCn | `agent/permissions.ts` / `Permissions.evaluate` | partial: Local deny/ask/allow rules, tool checks, mode handling and approvals exist. Upstream classifier, remote exceptions and complete policy semantics are not reproduced. |
| Pe | `models/model-runtime.ts` / `ModelRuntime` | partial: Explicit Pi model selection replaces upstream environment/gateway precedence. |
| Sd | `models/model-runtime.ts` / `ModelRuntime` | partial: Local model/provider resolution exists; upstream alternate-provider/null model-entry selection is not reproduced. |
| hp | None reviewed | unresolved: No reviewed runtime counterpart. Preserving a source function does not implement its behavior. |
| ym | None reviewed | unresolved: No reviewed runtime counterpart. Preserving a source function does not implement its behavior. |
| Af | `agent/session-paths.ts` / `getProjectsDirectory` | partial: Pure base/projects path composition is ported; upstream base-directory identity resolution is caller-owned and the local adapter stores sessions under .sessions. |
| Pu | `agent/session-paths.ts` / `getSessionTranscriptPath` | partial: Pure project-directory/session-id.jsonl composition is ported and used by SessionManager; upstream host/project identity resolution remains outside the port. |
| wrn | `agent/session-paths.ts` / `getSubagentTranscriptDirectory` | partial: Pure project/session/subagents composition is ported; local child sessions persist under parent .sessions/<id>/subagents. Upstream base/session resolution differs. |
| Zm | `agent/session-paths.ts` / `getAgentTranscriptPath` | partial: Pure agent-<id>.jsonl composition and explicit optional subdirectory are ported; upstream host-scoped agentTranscriptSubdirs ownership/map is replaced by caller-selected inputs. |
| mPt | `agent/agent.ts` / `Agent.request` | partial: Local model streaming wrapper exists; source fallback exception/wrapper chain is not reproduced. |
| YR | `agent/prompt-reconstruction.ts` / `renderReconstructedSystem` | partial: Local selected sections render with explicit gates; upstream wrapper, hook and cache transformations remain unresolved. |
| Aun | `agent/prompt-reconstruction.ts` / `reconstructedSystemSections` | partial: Local tool/profile/style/gate options exist; upstream private traits and model/account-derived configuration resolution remain unresolved. |
| Oun | `agent/prompt-reconstruction.ts` / `reconstructedSystemSections` | partial: Local standard/lean/tagged branches group preserved sections with explicit flags; private model/account gates, cache ownership and complete source composition remain incomplete. |
| hcr | `agent/agent-session.ts` / `createAgentSession` | partial: Local custom system prompt selection and append behavior exist; coordinator, override middleware and all upstream agent/tool addition precedence remain incomplete. |
| cD | `agent/agent-session.ts` / `AgentSession.prompt` | partial: Local turn lifecycle and hooks exist; original resource ownership, finalization and command state protocols are not a literal port. |
| Hd | `agent/agent-session.ts` / `AgentSession.prompt` | partial: Local rounds, queues, bounded recovery, explicit model fallback and compaction exist; full source cache/memory/continuation protocols and classifier/model delivery semantics remain incomplete. |

Literal parity still requires the omitted wrappers and imported helpers, actual model/account/feature flags, caller-specific section order and cache boundaries, upstream transcript/storage semantics, permission rule/classifier machinery, hooks, tool schemas and services, and the full queue/retry/fallback/continuation protocols. References in a recovered body prove a dependency is used; they do not recover its behavior. The original executable also contains code and resources outside this selected extraction.

Prompt gates are preserved as source annotations. Their current values were not captured. The local harness deliberately binds its available tools and uses its own model transport; those choices must not be reported as upstream behavior. Any future claim of implementation needs a reviewed source-to-runtime mapping and tests for the applicable branches and failure paths.

Regenerate after runtime edits with `bun scripts/import-claude-reconstruction.cjs <study archive> <workspace with Babel parser/traverse>`. Existing evidence is accepted only when byte-identical. Run `bun test tests/reconstruction-manifest.test.ts` to check evidence digests, total function/prompt coverage and mapping consistency.

## Additional original helpers

The 23 additional selections preserve original function or variable-declarator text from verified module bytes. They supplement the original 263 reading derivatives. Variable selections preserve only the selected declarator, wrapped with its original declaration kind; neighboring declarators are not executed or copied. All requested names resolved; bounded misses: 0.

| Original helper | Local counterpart | Status and gap |
|---|---|---|
| b0s | `agent/request-context.ts` / `RequestContext.microcompact` | partial: Local old-result compaction uses local messages and transcript references; upstream telemetry, cache and agent bookkeeping are omitted. |
| pCo | `agent/request-context.ts` / `RequestContext.microcompact` | partial: Local eligibility/keep-recent selection exists; upstream message types and token estimator differ. |
| ton | `agent/request-context.ts` / `RequestContext.microcompact` | partial: Local request projection replaces old tool outputs without rewriting full transcript; upstream image/document/attribution behavior is incomplete. |
| hl | `agent/request-context.ts` / `RequestContext.microcompact` | partial: Local eligible tool-call selection corresponds to the selected source role; upstream message and registry identity differ. |
| fl | `agent/request-context.ts` / `RequestContext.microcompact` | partial: Local text-size estimate is not upstream text/image/document/search-result token accounting. |
| KGn | None reviewed | unresolved: Original helper or supporting constant retained; no separate reviewed local implementation mapping. |
| Ct | None reviewed | unresolved: Original helper or supporting constant retained; no separate reviewed local implementation mapping. |
| ml | None reviewed | unresolved: Original helper or supporting constant retained; no separate reviewed local implementation mapping. |
| St | None reviewed | unresolved: Original helper or supporting constant retained; no separate reviewed local implementation mapping. |
| Tt | None reviewed | unresolved: Original helper or supporting constant retained; no separate reviewed local implementation mapping. |
| Tat | `agent/resources.ts` / `Resources.skillCatalog` | partial: Local skill-catalog budget exists; source account/model-dependent budget helpers are unresolved. |
| qun | `agent/resources.ts` / `Resources.skillCatalog` | partial: Local name-preserving description budget and cap exist; original popularity-based priority, command metadata and special-skill rules are incomplete. |
| TT | `agent/project-instructions.ts` / `projectInstructions` | partial: Local ancestor instruction collection exists; source session caches, reread backoff, remote project context and plugin middleware are incomplete. |
| yLo | `agent/project-instructions.ts` / `projectInstructions` | partial: Local project instructions load from disk; source identity, attached project, session storage and plugin transformations are absent. |
| LEe | `agent/runtime-prompts.ts` / `compactionPrompt` | partial: Explicit local compaction variants bind preserved strings; upstream trigger and runtime control paths are incomplete. |
| _Wr | `agent/agent-session.ts` / `AgentSession.compactHistory` | partial: Local compaction and context rehydration exist; source recent-file/background-agent/shell coverage differs. |
| Oe | `agent/project-instructions.ts` / `projectInstructions` | partial: Local ancestor AGENTS.md/CLAUDE.md modes exist; upstream plugin events, managed scope, filesystem abstraction and telemetry are incomplete. |
| cdn | `agent/recovery-prompts.ts` / `recoveryPrompts.invalidToolCall` | partial: Exact decoded constant text is retained locally; complete source recovery decision gates and delivery semantics remain partial. |
| udn | `agent/recovery-prompts.ts` / `recoveryPrompts.invisibleResponse` | partial: Exact decoded constant text is retained locally; complete source recovery decision gates and delivery semantics remain partial. |
| hht | `agent/recovery-prompts.ts` / `recoveryPrompts.outputLimit` | partial: Exact decoded constant text is retained locally; complete source recovery decision gates and delivery semantics remain partial. |
| yht | `agent/recovery-prompts.ts` / `recoveryPrompts.thinkingLimit` | partial: Exact decoded constant text is retained locally; complete source recovery decision gates and delivery semantics remain partial. |
| Z$t | `agent/recovery-prompts.ts` / `recoveryPrompts.interruptedStream` | partial: Exact decoded constant text is retained locally; complete source recovery decision gates and delivery semantics remain partial. |
| eUt | `agent/recovery-prompts.ts` / `recoveryPrompts.interruptedStreamReplace` | partial: Exact decoded constant text is retained locally; complete source recovery decision gates and delivery semantics remain partial. |

The six recovery constants are traced from imports in `chunk-69x01yat.js` to exports and selected variable declarations in `chunk-b39hwker.js`. [recovery-constants.json](../reconstruction/claude-code-2.1.301/evidence/recovery-constants.json) holds decoded text and ranges. Decoding accepts only string literals and string concatenation. The source guard test compares local values with those inert captured declarations; it never executes captured code.

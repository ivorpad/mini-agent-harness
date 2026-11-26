import type { ModelDefinition, ModelRuntime } from "../models/model-runtime.ts";
import { Agent } from "./agent.ts";
import { SessionManager } from "./session-manager.ts";
import type { Message } from "./messages.ts";
import type { AssistantMessage, ToolCallStreamEvent } from "../models/providers.ts";
import type { QueueMode, ThinkingBudgets, ThinkingLevel } from "./types.ts";
import { BashTool, type BashToolOptions } from "../tools/bash-tool.ts";
import { buildSystemPrompt } from "./system-prompt.ts";
import { RequestContext } from "./request-context.ts";
import { extractToolOutputExcerpts, type ToolExcerpt } from "./tool-output-excerpts.ts";
import { connectMcpTools, type McpServerConfig } from "../tools/mcp-tools.ts";
import { ToolRegistry } from "../tools/tool-registry.ts";
import { ToolExecutor } from "../tools/tool-executor.ts";
import { Hooks, type HookDefinition, type HookEvent, type HookInput, type HookObservation } from "../tools/hooks.ts";
import type { PermissionRule } from "./permissions.ts";
import type { PromptAssemblyOptions } from "./prompt-reconstruction.ts";
import type { InstructionMode } from "./project-instructions.ts";
import { recoveryPrompts } from "./recovery-prompts.ts";
import { loadLocalMemory } from "./local-memory.ts";
import { continuationState, renderContinuation, isContinuationState, type ContinuationState } from "./continuation.ts";
import { Resources } from "./resources.ts";
import { createWorkspaceTools, createSkillTool } from "../tools/workspace-tools.ts";
import type { Tool } from "../tools/tool.ts";
import { Permissions, type PermissionMode, type RuntimeInteraction } from "./permissions.ts";
import { compactionPrompt, subagentPrompt } from "./runtime-prompts.ts";
import { createAgentTools, type Todo } from "../tools/agent-tools.ts";
import { readFile, writeFile, rename } from "node:fs/promises";

export interface CreateAgentSessionOptions {
  cwd: string;
  modelRuntime: ModelRuntime;
  model: ModelDefinition;
  systemPrompt?: string;
  thinkingLevel?: ThinkingLevel;
  sessionManager?: SessionManager;
  sessionFile?: string;
  blockImages?: boolean;
  steeringMode?: QueueMode;
  followUpMode?: QueueMode;
  thinkingBudgets?: ThinkingBudgets;
  maxRetryDelayMs?: number;
  bash?: Omit<BashToolOptions, "root"> & { root?: string };
  tools?: Tool[];
  selectedTools?: string[];
  resources?: Resources;
  agentDir?: string;
  skills?: string[];
  skillPaths?: string[];
  promptPaths?: string[];
  appendSystemPrompt?: string;
  maxRounds?: number;
  permissionMode?: PermissionMode;
  interaction?: RuntimeInteraction;
  compactThreshold?: number;
  subagent?: boolean;
  hooks?: HookDefinition[];
  permissionRules?: PermissionRule[];
  promptOptions?: PromptAssemblyOptions;
  instructionMode?: InstructionMode;
  memoryDirectory?: string;
  fallbackModels?: ModelDefinition[];
  mcpServers?: Record<string, McpServerConfig>;
}

export type SessionEvent =
  | ToolCallStreamEvent
  | { type: "agent_start" }
  | { type: "hook"; observation: HookObservation }
  | { type: "transition"; reason: string }
  | { type: "queue"; steering: number; followUps: number }
  | { type: "message_end"; message: Message }
  | { type: "text_delta"; text: string }
  | { type: "tool_execution_start"; toolCallId: string; toolName: string }
  | { type: "tool_execution_end"; toolCallId: string; toolName: string; content: string; isError: boolean }
  | { type: "agent_end" };

export class AgentSession {
  readonly agent: Agent;
  readonly sessionManager: SessionManager;
  readonly context = new RequestContext();
  private readonly listeners = new Set<(event: SessionEvent) => void>();
  private running = false;
  private readonly idleWaiters = new Set<() => void>();
  private controller?: AbortController;
  private selectedNames: string[];
  private executionMode: PermissionMode = "default";
  readonly todos: Todo[] = [];
  readonly executor: ToolExecutor;
  readonly registry: ToolRegistry;
  private started = false;
  private closed = false;
  private readonly steering: string[] = [];
  private readonly followUps: string[] = [];
  private readonly hookContext: string[] = [];
  private preventContinuation = false;
  private continuation?: ContinuationState;

  constructor(agent: Agent, sessionManager: SessionManager,
    readonly resources?: Resources, readonly toolCatalog: Tool[] = agent.options.tools ?? [],
    private readonly refreshPrompt?: () => Promise<string>, readonly maxRounds = 30,
    readonly permissions = new Permissions(), readonly compactThreshold = 240_000,
    private readonly runtimeOptions: { hooks?: HookDefinition[]; cwd?: string; fallbackModels?: ModelDefinition[]; subagent?: boolean; cleanup?: () => Promise<void> } = {}) {
    this.agent = agent;
    this.sessionManager = sessionManager;
    this.selectedNames = agent.options.tools?.map(tool => tool.name) ?? [];
    this.registry = new ToolRegistry({ base: () => this.toolCatalog });
    this.executor = new ToolExecutor({ permissions, hooks: runtimeOptions.hooks, cwd: runtimeOptions.cwd,
      onHook: observation => this.emit({ type: "hook", observation }),
      onContext: text => this.hookContext.push(text), onPreventContinuation: () => { this.preventContinuation = true; } });
  }

  queueState(): { steering: number; followUps: number } { return { steering: this.steering.length, followUps: this.followUps.length }; }
  steer(content: string): void { this.enqueue(this.steering, content); }
  followUp(content: string): void { this.enqueue(this.followUps, content); }
  private enqueue(queue: string[], content: string): void {
    if (!this.running) throw new Error("No request is running; submit a normal prompt");
    if (!content.trim()) throw new Error("Queued input must not be empty");
    queue.push(content); this.emit({ type: "queue", ...this.queueState() });
  }
  private async foldQueue(queue: string[], mode: QueueMode): Promise<boolean> {
    if (!queue.length) return false;
    const count = mode === "all" ? queue.length : 1;
    for (let index = 0; index < count; index++) {
      const content = queue[0]!;
      const expanded = this.resources ? await this.resources.expandInput(content) : content;
      await this.append({ role: "user", content: expanded }); queue.shift();
    }
    this.emit({ type: "queue", ...this.queueState() }); return true;
  }
  async runHook(event: HookEvent, signal: AbortSignal, extra: Partial<HookInput> = {}) {
    const result = await this.executor.hooks.run({ event, sessionId: this.sessionManager.id,
      transcriptPath: this.sessionManager.sessionFile, ...extra }, signal);
    for (const text of result.context) this.hookContext.push(text);
    return result;
  }
  private async flushHookContext(): Promise<void> {
    if (this.hookContext.length) await this.append({ role: "system", content: `Additional context from configured hooks:\n${this.hookContext.splice(0).join("\n\n")}` });
  }
  private projected(): Message[] {
    const messages = this.context.project(this.agent.state.messages);
    if (this.context.checkpoint() && this.continuation) messages.unshift({ role: "system", content: renderContinuation(this.continuation, this.sessionManager.sessionFile) });
    return messages;
  }
  restoreContinuation(state: ContinuationState): void {
    this.continuation = structuredClone(state);
    this.resources?.restoreLoadedSkills(state.skills);
    if (state.todos) this.todos.splice(0, this.todos.length, ...structuredClone(state.todos));
  }
  async close(): Promise<void> {
    if (this.closed) return;
    if (this.running) throw new Error("Cancel and await the current request before closing the session");
    const results = await Promise.allSettled([
      this.runHook("SessionEnd", new AbortController().signal), this.runtimeOptions.cleanup?.(),
    ]);
    const failures = results.filter(result => result.status === "rejected").map(result => result.reason);
    if (failures.length) throw new AggregateError(failures, "Session cleanup failed; close can be retried");
    this.closed = true;
  }

  waitForIdle(): Promise<void> {
    if (!this.running) return Promise.resolve();
    return new Promise(resolve => this.idleWaiters.add(resolve));
  }
  private finishRunning(): void {
    this.running = false;
    for (const resolve of this.idleWaiters) resolve();
    this.idleWaiters.clear();
  }

  abort(): void { this.controller?.abort(new Error("Request cancelled")); }

  setInteraction(interaction: RuntimeInteraction | undefined): void { this.permissions.interaction = interaction; }

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    if (this.running) throw new Error("Wait for the current request to finish");
    const previous = this.permissions.mode;
    await this.changePermissionMode(mode);
    if (mode === "plan" && previous !== "plan") this.executionMode = previous;
  }

  private async changePermissionMode(mode: PermissionMode): Promise<void> {
    const previous = this.permissions.mode;
    this.permissions.mode = mode;
    try { await this.applyToolSelection(this.selectedNames); }
    catch (error) { this.permissions.mode = previous; throw error; }
  }

  async enterPlan(signal: AbortSignal): Promise<string> {
    if (this.permissions.mode === "plan") return "Already in plan mode";
    if (!this.permissions.interaction || !await this.permissions.interaction.confirm({ tool: "enter_plan_mode", arguments: {}, signal }))
      throw new Error("User did not approve entering plan mode");
    signal.throwIfAborted();
    this.executionMode = this.permissions.mode;
    await this.changePermissionMode("plan");
    return "Plan mode active. Save the plan with write_plan, then request approval with exit_plan_mode.";
  }

  async writePlan(content: string): Promise<string> {
    if (this.permissions.mode !== "plan") throw new Error("Enter plan mode before writing a plan");
    if (!content.trim()) throw new Error("Plan must not be empty");
    await writeFile(this.sessionManager.sessionFile + ".plan.md", content, { mode: 0o600 });
    return "Plan saved. Use exit_plan_mode when it is ready for approval.";
  }

  async exitPlan(signal: AbortSignal): Promise<string> {
    if (this.permissions.mode !== "plan") throw new Error("Not in plan mode");
    const plan = await readFile(this.sessionManager.sessionFile + ".plan.md", "utf8");
    if (!plan.trim()) throw new Error("Write a nonempty plan first");
    if (!this.permissions.interaction || !await this.permissions.interaction.confirm({ tool: "exit_plan_mode", arguments: { plan }, signal }))
      throw new Error("Plan was not approved. Stay in plan mode and revise it.");
    signal.throwIfAborted();
    await this.changePermissionMode(this.executionMode);
    return "Plan approved. Continue implementing the agreed plan.";
  }

  private async compactHistory(signal: AbortSignal, keepCurrentTurn = false): Promise<string> {
    const all = this.agent.state.messages;
    const through = keepCurrentTurn ? all.findLastIndex(message => message.role === "user") : all.length;
    if (through <= (this.context.checkpoint()?.through ?? 0)) return "No earlier complete turns to compact";
    const messages = this.context.project(all.slice(0, through));
    if (this.continuation) messages.unshift({ role: "system", content: renderContinuation(this.continuation, this.sessionManager.sessionFile) });
    if (!messages.length) return "Nothing to compact";
    const pre = await this.runHook("PreCompact", signal);
    if (pre.decision === "deny" || pre.preventContinuation) throw new Error(pre.reason ?? "Compaction blocked by hook");
    const reply = await this.agent.options.modelRuntime.complete(this.agent.state.model, messages, {
      systemPrompt: compactionPrompt(), thinkingLevel: this.agent.state.thinkingLevel,
      sessionId: this.sessionManager.id, tools: [], signal,
    });
    signal.throwIfAborted();
    if (!reply.content.trim() || reply.toolCalls?.length) throw new Error("Compaction must return nonempty text without tool calls");
    const plan = await readFile(this.sessionManager.sessionFile + ".plan.md", "utf8").catch(error => {
      if (error.code === "ENOENT") return undefined; throw error;
    });
    const restored = continuationState(all.slice(0, through), this.resources?.loadedSkills() ?? [], plan);
    restored.todos = structuredClone(this.todos);
    const checkpoint = { through, content: reply.content, state: restored };
    new RequestContext().setSummary(all, through, reply.content);
    const file = this.sessionManager.sessionFile + ".context.json";
    const temporary = file + ".tmp";
    await writeFile(temporary, JSON.stringify(checkpoint) + "\n", { mode: 0o600 });
    await rename(temporary, file);
    this.context.setSummary(this.agent.state.messages, checkpoint.through, checkpoint.content);
    this.continuation = restored;
    await this.runHook("PostCompact", signal);
    await this.flushHookContext();
    return "Conversation compacted. Full transcript remains on disk.";
  }

  async compact(): Promise<string> {
    if (this.running) throw new Error("Wait for the current request to finish");
    this.running = true; this.controller = new AbortController();
    try { return await this.compactHistory(this.controller.signal); }
    finally { this.finishRunning(); this.controller = undefined; }
  }

  async selectTools(names: string[]): Promise<void> {
    if (this.running) throw new Error("Wait for the current request to finish");
    await this.applyToolSelection(names);
  }

  private async applyToolSelection(names: string[]): Promise<void> {
    const selected = [...new Set(names)].map(name => {
      const tool = this.registry.lookup(name, this.toolCatalog);
      if (!tool) throw new Error(`Unknown tool: ${name}`);
      return tool;
    });
    const previous = this.agent.options.tools;
    this.agent.options.tools = selected.filter(tool => (tool.isEnabled?.() ?? true) && this.permissions.advertises(tool));
    try { if (this.refreshPrompt) this.agent.state.systemPrompt = await this.refreshPrompt(); }
    catch (error) { this.agent.options.tools = previous; throw error; }
    this.selectedNames = selected.map(tool => tool.name);
  }

  async selectSkills(names: string[]): Promise<void> {
    if (this.running) throw new Error("Wait for the current request to finish");
    if (!this.resources) throw new Error("No skill catalog loaded");
    const previous = this.resources.enabledSkills().map(skill => skill.name);
    this.resources.selectSkills(names);
    try { if (this.refreshPrompt) this.agent.state.systemPrompt = await this.refreshPrompt(); }
    catch (error) { this.resources.selectSkills(previous); throw error; }
  }

  subscribe(listener: (event: SessionEvent) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  async extractToolResults(
    indices: number[],
    options: { signal?: AbortSignal; task?: string; onProgress?: (completed: number, total: number) => void } = {},
  ): Promise<ToolExcerpt[]> {
    if (this.running) throw new Error("Wait for the current request to finish");
    this.running = true;
    try {
      return await extractToolOutputExcerpts(this.agent.options.modelRuntime, this.agent.state.model,
        this.sessionManager.getMessages(), indices, options);
    } finally {
      this.finishRunning();
    }
  }

  private emit(event: SessionEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  private async append(message: Message): Promise<void> {
    await this.sessionManager.append(message);
    this.agent.state.messages = this.sessionManager.getMessages();
    this.emit({ type: "message_end", message: structuredClone(message) });
  }

  async prompt(content: string): Promise<AssistantMessage> {
    if (this.closed) throw new Error("Session is closed");
    if (this.running) throw new Error("A prompt is already running");
    this.running = true;
    this.controller = new AbortController();
    const signal = this.controller.signal;
    try {
      this.emit({ type: "agent_start" });
      this.preventContinuation = false;
      if (!this.started) {
        const start = await this.runHook("SessionStart", signal);
        if (start.decision === "deny" || start.preventContinuation) throw new Error(start.reason ?? "Session start blocked by hook");
        this.started = true;
      }
      const submitted = await this.runHook("UserPromptSubmit", signal, { prompt: content });
      if (submitted.decision === "deny" || submitted.preventContinuation) throw new Error(submitted.reason ?? "Prompt blocked by hook");
      const expanded = this.resources ? await this.resources.expandInput(content) : content;
      await this.append({ role: "user", content: expanded });
      await this.flushHookContext();
      let rounds = 0;
      let malformedRetried = false, thinkingRetried = false, outputRecoveries = 0, stopBlocks = 0;
      let fallbackIndex = 0;
      while (true) {
        signal.throwIfAborted();
        await this.foldQueue(this.steering, this.agent.options.steeringMode);
        this.context.microcompact(this.agent.state.messages, this.sessionManager.sessionFile);
        if (this.refreshPrompt) this.agent.state.systemPrompt = await this.refreshPrompt();
        if (JSON.stringify(this.projected()).length > this.compactThreshold) {
          const start = this.agent.state.messages.findLastIndex(message => message.role === "user");
          if (JSON.stringify(this.agent.state.messages.slice(start)).length > this.compactThreshold)
            throw new Error("The current turn exceeds the context budget. Narrow the task or request smaller tool output.");
          await this.compactHistory(signal, true);
          if (JSON.stringify(this.projected()).length > this.compactThreshold)
            throw new Error("The current turn exceeds the context budget. Narrow the task or request smaller tool output.");
        }
        if (++rounds > this.maxRounds) throw new Error(`Stopped after ${this.maxRounds} model rounds. Send a follow-up to continue.`);
        let reply: AssistantMessage;
        try {
          reply = await this.agent.request(
            text => this.emit({ type: "text_delta", text }),
            event => this.emit(event), this.projected(), signal);
        } catch (error) {
          signal.throwIfAborted();
          const fallback = this.runtimeOptions.fallbackModels?.[fallbackIndex++];
          if (!fallback) throw error;
          this.agent.state.model = fallback;
          this.emit({ type: "transition", reason: `model_fallback:${fallback.provider}/${fallback.modelName}` });
          continue;
        }
        await this.append(reply);
        if (!reply.toolCalls?.length) {
          const stop = reply.native?.stopReason;
          if (stop === "toolUse") {
            if (malformedRetried) throw new Error("The model's tool call could not be parsed (retry also failed).");
            malformedRetried = true;
            await this.append({ role: "system", content: recoveryPrompts.invalidToolCall });
            this.emit({ type: "transition", reason: "malformed_tool_use_retry" }); continue;
          }
          if (stop === "length" && outputRecoveries++ < 3) {
            await this.append({ role: "system", content: recoveryPrompts.outputLimit });
            this.emit({ type: "transition", reason: "max_output_tokens_recovery" }); continue;
          }
          if (!reply.content.trim() && !thinkingRetried) {
            thinkingRetried = true;
            await this.append({ role: "system", content: recoveryPrompts.invisibleResponse });
            this.emit({ type: "transition", reason: "thinking_only_retry" }); continue;
          }
          if (this.steering.length) continue;
          const stopped = await this.runHook("Stop", signal, { stopHookActive: stopBlocks > 0, output: reply.content });
          await this.flushHookContext();
          if (!stopped.preventContinuation && stopped.decision === "deny" && stopBlocks++ < 8) {
            await this.append({ role: "system", content: `Stop hook requested continued work: ${stopped.reason ?? "Complete the outstanding checks before stopping."}` });
            this.emit({ type: "transition", reason: "stop_hook_blocking" }); continue;
          }
          if (!stopped.preventContinuation && await this.foldQueue(this.followUps, this.agent.options.followUpMode)) continue;
          return reply;
        }
        malformedRetried = false;
        for (const call of reply.toolCalls) {
          this.emit({ type: "tool_execution_start", toolCallId: call.id, toolName: call.name });
          let content: string;
          let isError = false;
          try {
            signal.throwIfAborted();
            const tool = this.registry.lookup(call.name, this.agent.options.tools ?? []);
            if (!tool) throw new Error(`Unknown tool: ${call.name}`);
            if (call.argumentsError) throw new Error(`Invalid tool arguments: ${call.argumentsError}`);
            if (this.preventContinuation) throw new Error("A hook stopped the remaining tool batch");
            content = await this.executor.execute(tool, call.arguments, { signal, toolUseId: call.id });
          } catch (error) {
            isError = true;
            content = JSON.stringify({ error: error instanceof Error ? error.message : String(error) });
          }
          await this.append({ role: "tool", toolCallId: call.id, content, isError });
          this.emit({ type: "tool_execution_end", toolCallId: call.id, toolName: call.name, content, isError });
        }
        signal.throwIfAborted();
        const batch = await this.runHook("PostToolBatch", signal);
        await this.flushHookContext();
        if (this.preventContinuation || batch.preventContinuation || batch.decision === "deny")
          return { role: "assistant", content: batch.reason ?? "Execution stopped by a configured hook." };
      }
    } finally {
      this.finishRunning();
      this.controller = undefined;
      this.emit({ type: "agent_end" });
    }
  }
}

export async function createAgentSession(
  options: CreateAgentSessionOptions,
): Promise<{ session: AgentSession }> {
  const bashOptions = { ...options.bash, root: options.bash?.root ?? options.cwd };
  const permissions = new Permissions(options.permissionMode, { rules: options.permissionRules });
  permissions.interaction = options.interaction;
  const resources = options.resources ?? await Resources.load({ cwd: options.cwd, agentDir: options.agentDir,
    skills: options.skills, skillPaths: options.skillPaths, promptPaths: options.promptPaths });
  // Only resource directories explicitly selected by the user extend shell reads.
  const sandboxOptions = { ...bashOptions, sandbox: { ...bashOptions.sandbox,
    allowRead: [...(bashOptions.sandbox?.allowRead ?? []), ...resources.enabledSkills().map(skill => skill.baseDir)] } };
  const mcp = options.mcpServers && !options.subagent ? await connectMcpTools({ servers: options.mcpServers, cwd: options.cwd }) : undefined;
  try {
    let session: AgentSession;
    const baseTools = options.tools ?? [new BashTool(sandboxOptions), ...createWorkspaceTools(sandboxOptions), createSkillTool(resources),
      ...(!options.subagent ? createAgentTools({ permissions,
        updateTodos(todos) { session.todos.splice(0, session.todos.length, ...structuredClone(todos)); },
        enterPlan: signal => session.enterPlan(signal),
        writePlan: content => session.writePlan(content),
        exitPlan: signal => session.exitPlan(signal),
        async runTask(kind, prompt, signal) {
          signal?.throwIfAborted();
          const selectedReadTools = session.agent.options.tools?.filter(tool => tool.access === "read") ?? [];
          const childManager = await SessionManager.createSubagent(session.sessionManager);
          const { session: child } = await createAgentSession({ sessionManager: childManager, cwd: options.cwd, modelRuntime: options.modelRuntime,
            model: session.agent.state.model, thinkingLevel: session.agent.state.thinkingLevel, tools: selectedReadTools,
            resources: resources.fork(), permissionMode: "plan", subagent: true, systemPrompt: subagentPrompt(kind, { tools: selectedReadTools.map(tool => tool.name) }), maxRounds: 15,
            hooks: options.hooks,
          });
          const cancel = () => child.abort(); signal?.addEventListener("abort", cancel, { once: true });
          let started = false, output: string | undefined, failure: unknown;
          try {
            signal?.throwIfAborted();
            const starting = await session.runHook("SubagentStart", signal ?? new AbortController().signal, { agentType: kind });
            if (starting.decision === "deny" || starting.preventContinuation) throw new Error(starting.reason ?? "Subagent start blocked by hook");
            started = true;
            const pending = child.prompt(prompt);
            if (signal?.aborted) child.abort();
            const reply = await pending;
            output = reply.content;
            return JSON.stringify({ result: reply.content, transcript: child.sessionManager.sessionFile });
          } catch (error) { failure = error; throw error; }
          finally {
            signal?.removeEventListener("abort", cancel);
            const cleanup = await Promise.allSettled([child.close(), ...(started ? [session.runHook("SubagentStop", new AbortController().signal,
              { agentType: kind, output, ...(failure ? { error: failure instanceof Error ? failure.message : String(failure) } : {}) })] : [])]);
            const errors = cleanup.filter(result => result.status === "rejected").map(result => result.reason);
            if (errors.length) throw new AggregateError([...(failure ? [failure] : []), ...errors], "Subagent cleanup failed");
          }
        },
      }) : [])];
    const registry = new ToolRegistry({ base: baseTools, sessionMcpTools: mcp?.tools });
    const toolCatalog = registry.assembleToolPool();
    const selected = (options.selectedTools ?? toolCatalog.map(tool => tool.name)).map(name => {
      const tool = registry.lookup(name, toolCatalog);
      if (!tool) throw new Error(`Unknown tool: ${name}`);
      return tool.name;
    });
    let agent: Agent;
    const refreshPrompt = async () => {
      const prompt = options.systemPrompt !== undefined
        ? [options.systemPrompt, options.appendSystemPrompt].filter(value => value !== undefined).join("\n\n")
        : await buildSystemPrompt({ ...bashOptions,
        tools: agent?.options.tools ?? toolCatalog.filter(tool => selected.includes(tool.name)),
        resources, appendPrompt: options.appendSystemPrompt, permissionMode: permissions.mode,
        promptOptions: { ...options.promptOptions,
          ...(options.memoryDirectory ? { memory: await loadLocalMemory(options.cwd, options.memoryDirectory) } : {}), model: { id: agent?.state.model.modelName ?? options.model.modelName },
          context: { automaticCompaction: true, rehydratesRecentFiles: true, rehydratesPlan: true, rehydratesSkills: true },
        }, instructionMode: options.instructionMode, planFile: session ? session.sessionManager.sessionFile + ".plan.md" : undefined });
      sandboxOptions.sandbox.allowRead = [...(bashOptions.sandbox?.allowRead ?? []),
        ...resources.enabledSkills().map(skill => skill.baseDir)];
      return prompt;
    };
    const systemPrompt = await refreshPrompt();
    const maxRounds = options.maxRounds ?? 30;
    if (!Number.isSafeInteger(maxRounds) || maxRounds < 1) throw new Error("maxRounds must be a positive integer");
    const sessionManager = options.sessionManager
      ?? (options.sessionFile
        ? await SessionManager.open(options.cwd, options.sessionFile)
        : await SessionManager.create(options.cwd));

    agent = new Agent({
      initialState: {
        systemPrompt,
        messages: sessionManager.getMessages(),
        model: options.model,
        thinkingLevel: options.thinkingLevel ?? "off",
      },
      modelRuntime: options.modelRuntime,
      sessionId: sessionManager.id,
      blockImages: options.blockImages ?? false,
      steeringMode: options.steeringMode ?? "one-at-a-time",
      followUpMode: options.followUpMode ?? "one-at-a-time",
      thinkingBudgets: options.thinkingBudgets,
      maxRetryDelayMs: options.maxRetryDelayMs,
      tools: toolCatalog.filter(tool => selected.includes(tool.name) && permissions.advertises(tool)),
    });

    session = new AgentSession(agent, sessionManager, resources, toolCatalog, refreshPrompt, maxRounds, permissions, options.compactThreshold,
      { hooks: options.hooks, cwd: options.cwd, fallbackModels: options.fallbackModels, subagent: options.subagent, cleanup: mcp ? () => mcp.close() : undefined });
    // Remember selected write tools while plan mode temporarily removes them.
    await session.selectTools(selected);
    try {
      const checkpoint: unknown = JSON.parse(await readFile(sessionManager.sessionFile + ".context.json", "utf8"));
      if (!checkpoint || typeof checkpoint !== "object" || !("through" in checkpoint) || typeof checkpoint.through !== "number"
        || !("content" in checkpoint) || typeof checkpoint.content !== "string") throw new Error("Invalid context checkpoint");
      session.context.setSummary(agent.state.messages, checkpoint.through, checkpoint.content);
      if ("state" in checkpoint) {
        if (!isContinuationState(checkpoint.state)) throw new Error("Invalid continuation state");
        session.restoreContinuation(checkpoint.state);
      }
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    return { session };
  } catch (error) {
    try { await mcp?.close(); } catch (cleanupError) { throw new AggregateError([error, cleanupError], "Session setup and MCP cleanup failed"); }
    throw error;
  }
}

import type { Tool } from "./tool.ts";
import type { Permissions } from "../agent/permissions.ts";
import { renderExtractedPrompt } from "../agent/extracted-prompts.ts";
import { todoToolPrompt } from "../agent/runtime-prompts.ts";

export interface Todo { content: string; status: "pending" | "in_progress" | "completed"; activeForm?: string }

export function createAgentTools(options: {
  permissions: Permissions;
  updateTodos(todos: Todo[]): void;
  enterPlan(signal: AbortSignal): Promise<string>;
  writePlan(content: string): Promise<string>;
  exitPlan(signal: AbortSignal): Promise<string>;
  runTask(kind: "explore" | "plan", prompt: string, signal?: AbortSignal): Promise<string>;
}): Tool[] {
  return [
    { name: "enter_plan_mode", aliases: ["EnterPlanMode"], access: "session",
      description: renderExtractedPrompt("prompt_66371999aaece578fdc6b4c9", { Jo: "ask_user", e: "", "We()": "" }),
      parameters: { type: "object", properties: {}, additionalProperties: false },
      execute: (_args, context) => options.enterPlan(context?.signal ?? new AbortController().signal) },
    { name: "write_plan", access: "session", description: "In plan mode, save the complete implementation plan in the session-owned plan file. This tool cannot write any workspace path.",
      parameters: { type: "object", properties: { content: { type: "string", minLength: 1 } }, required: ["content"], additionalProperties: false },
      execute: args => options.writePlan(args.content as string) },
    { name: "exit_plan_mode", aliases: ["ExitPlanMode"], access: "session",
      description: renderExtractedPrompt("prompt_7807d3968f3f127a80867381", { Jo: "ask_user" }),
      parameters: { type: "object", properties: {}, additionalProperties: false },
      execute: (_args, context) => options.exitPlan(context?.signal ?? new AbortController().signal) },
    { name: "todo", aliases: ["TodoWrite"], access: "session", description: todoToolPrompt(),
      parameters: { type: "object", properties: { todos: { type: "array", maxItems: 100, items: {
        type: "object", properties: { content: { type: "string", minLength: 1 }, status: { type: "string", enum: ["pending", "in_progress", "completed"] }, activeForm: { type: "string", minLength: 1, description: "Present continuous form of the task, for example Running tests" } },
        required: ["content", "status"], additionalProperties: false,
      } } }, required: ["todos"], additionalProperties: false },
      async execute(args) {
        const todos = args.todos as unknown as Todo[];
        if (todos.filter(todo => todo.status === "in_progress").length > 1) throw new Error("Only one task can be in progress");
        options.updateTodos(todos); return JSON.stringify({ todos });
      } },
    { name: "ask_user", aliases: ["AskUserQuestion"], access: "session", description: "Ask the user a focused question when a decision or missing information prevents progress. Supply optional choices. Wait for the actual answer; do not invent it.",
      parameters: { type: "object", properties: { question: { type: "string", minLength: 1 }, options: { type: "array", maxItems: 10, items: { type: "string" } } }, required: ["question"], additionalProperties: false },
      async execute(args, context) {
        if (!options.permissions.interaction) throw new Error("User interaction requires an interactive terminal");
        const signal = context?.signal ?? new AbortController().signal;
        const answer = await options.permissions.interaction.ask({ question: args.question as string, options: (args.options ?? []) as string[], signal });
        signal.throwIfAborted(); return JSON.stringify({ answer });
      } },
    { name: "task", aliases: ["Task", "Agent"], access: "session", description: "Delegate a focused codebase investigation to an Explore or Plan agent. The child uses the same Pi model with a separate conversation and only the parent's selected read tools. It cannot write files, run a shell, or spawn nested agents. Returns its findings and transcript path. Supply subagent_type: Explore to locate and understand code, or Plan to design an implementation. type: explore or plan is a compatibility alias.",
      parameters: { type: "object", properties: { subagent_type: { type: "string", enum: ["Explore", "Plan"] }, type: { type: "string", enum: ["explore", "plan"] }, prompt: { type: "string", minLength: 1 } }, required: ["prompt"], anyOf: [{ required: ["subagent_type"] }, { required: ["type"] }], additionalProperties: false },
      validateInput(args) {
        if (typeof args.subagent_type === "string" && args.type !== undefined && args.subagent_type.toLowerCase() !== args.type) throw new Error("Conflicting subagent_type and type");
      },
      execute: (args, context) => options.runTask((typeof args.subagent_type === "string" ? args.subagent_type.toLowerCase() : args.type) as "explore" | "plan", args.prompt as string, context?.signal) },
  ];
}

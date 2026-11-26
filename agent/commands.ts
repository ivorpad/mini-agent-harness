import type { AuthInteraction } from "@earendil-works/pi-ai";
import type { AgentSession } from "./agent-session.ts";
import { modelId, thinkingLevels } from "../harness-config.ts";
import type { ThinkingLevel } from "./types.ts";
import { permissionModes, type PermissionMode } from "./permissions.ts";

export async function runCommand(input: string, session: AgentSession,
  interaction?: AuthInteraction): Promise<string | undefined> {
  if (!input.startsWith("/")) return undefined;
  const [command, ...rest] = input.trim().split(/\s+/);
  const args = rest.join(" ");
  const runtime = session.agent.options.modelRuntime;
  const names = (text: string) => [...new Set(text.split(/[\s,]+/).filter(Boolean))];
  switch (command) {
    case "/help": return [
      "/model [provider/model]   Show or select a model",
      "/models [query]           Search Pi's model catalog",
      "/thinking [level]         off, minimal, low, medium, high, xhigh, max",
      "/tools [all|none|names]   Show or select tools (comma or space separated)",
      "/skills [all|none|names]  Show or select discovered skills",
      "/skill:name [task]        Read an explicitly invoked skill, then send task",
      "/permissions [mode]      default, acceptEdits, plan, bypassPermissions",
      "/plan                    Toggle enforced read-only planning",
      "/compact                 Summarize context and continue from it",
      "/todos                   Show the agent's current task list",
      "/system                   Inspect the effective system prompt",
      "/auth                     Show saved credential metadata",
      "/login [provider] [oauth|api_key]   Sign in using Pi",
      "/logout provider          Remove that provider's shared Pi login",
      "/session                  Show the session file",
      "Escape stops the current request. Ctrl+K opens the context panel.",
    ].join("\n");
    case "/models": {
      const models = runtime.getModels().filter(model => `${model.provider}/${model.id}`.toLowerCase().includes(args.toLowerCase()));
      return models.slice(0, 100).map(model => `${model.provider}/${model.id}`).join("\n")
        + (models.length > 100 ? `\nShowing 100 of ${models.length}. Narrow /models with a query.` : "") || "No matching models";
    }
    case "/model":
      if (args) session.agent.state.model = runtime.getModel(...modelId(args));
      return `Model: ${session.agent.state.model.provider}/${session.agent.state.model.modelName}`;
    case "/thinking":
      if (args) {
        if (!thinkingLevels.includes(args as ThinkingLevel)) throw new Error(`Choose ${thinkingLevels.join(", ")}`);
        session.agent.state.thinkingLevel = args as ThinkingLevel;
      }
      return `Thinking: ${session.agent.state.thinkingLevel}`;
    case "/tools": {
      if (args) await session.selectTools(args === "all" ? session.toolCatalog.map(tool => tool.name) : args === "none" ? [] : names(args));
      const selected = new Set(session.agent.options.tools?.map(tool => tool.name));
      return session.toolCatalog.map(tool => `${selected.has(tool.name) ? "[x]" : "[ ]"} ${tool.name}: ${tool.description}`).join("\n");
    }
    case "/skills": {
      if (!session.resources) return "No skill catalog loaded";
      if (args) await session.selectSkills(args === "all" ? session.resources.skills.map(skill => skill.name) : args === "none" ? [] : names(args));
      const selected = new Set(session.resources.enabledSkills().map(skill => skill.name));
      return session.resources.skills.map(skill => `${selected.has(skill.name) ? "[x]" : "[ ]"} ${skill.name}${skill.disableModelInvocation ? " (explicit invocation only)" : ""}: ${skill.description}`).join("\n") || "No skills found. Add .agents/skills/<name>/SKILL.md or configure skillPaths.";
    }
    case "/permissions":
      if (args) {
        if (!permissionModes.includes(args as PermissionMode)) throw new Error(`Choose ${permissionModes.join(", ")}`);
        await session.setPermissionMode(args as PermissionMode);
      }
      return `Permissions: ${session.permissions.mode}`;
    case "/plan":
      await session.setPermissionMode(session.permissions.mode === "plan" ? "default" : "plan");
      return `Permissions: ${session.permissions.mode}`;
    case "/compact": return session.compact();
    case "/todos": return session.todos.map(todo => `${todo.status === "completed" ? "[x]" : todo.status === "in_progress" ? "[>]" : "[ ]"} ${todo.content}`).join("\n") || "No tasks yet";
    case "/system": return session.agent.state.systemPrompt;
    case "/session": return session.sessionManager.sessionFile;
    case "/auth": return (await runtime.authStatus()).map(info => `${info.providerId}: ${info.type}`).join("\n") || "No saved Pi credentials. Use /login provider or bun run login provider.";
    case "/login": {
      if (!rest[0]) return runtime.getProviders().filter(provider => provider.auth.oauth || provider.auth.apiKey?.login)
        .map(provider => `${provider.id}: ${provider.auth.oauth ? "oauth " : ""}${provider.auth.apiKey?.login ? "api_key" : ""}`).join("\n");
      if (!interaction) throw new Error("Login needs an interactive terminal. Run bun run login provider.");
      const type = rest[1] ?? "oauth";
      if (type !== "oauth" && type !== "api_key") throw new Error("Choose oauth or api_key");
      await runtime.login(rest[0], type, interaction);
      return `Signed in to ${rest[0]} using Pi. Select a model with /model ${rest[0]}/<model>.`;
    }
    case "/logout":
      if (!args) throw new Error("Use /logout provider. This also signs Pi out of that provider.");
      await runtime.logout(args);
      return `Removed the shared Pi login for ${args}.`;
    default: return undefined;
  }
}

import type { AgentSession } from "../agent/agent-session.ts";

export interface CommandItem { name: string; description: string; insert?: boolean }
export const builtinCommands: CommandItem[] = [
  { name: "/login", description: "Sign in to a model provider using Pi" },
  { name: "/model", description: "Search and switch models" },
  { name: "/skills", description: "Choose which skills the agent can use" },
  { name: "/tools", description: "Choose the agent's available tools" },
  { name: "/thinking", description: "Set reasoning effort" },
  { name: "/permissions", description: "Choose tool approval and execution mode" },
  { name: "/plan", description: "Toggle enforced read-only planning" },
  { name: "/compact", description: "Summarize context and keep working" },
  { name: "/todos", description: "Show the agent's task list" },
  { name: "/auth", description: "Inspect saved Pi login metadata" },
  { name: "/logout", description: "Remove a shared Pi login" },
  { name: "/context", description: "Inspect and edit the next request context" },
  { name: "/system", description: "Read the effective system prompt" },
  { name: "/session", description: "Show the saved session path" },
  { name: "/models", description: "Search the model catalog" },
  { name: "/help", description: "Show command usage" },
];
export function commandCatalog(session: AgentSession): CommandItem[] {
  const commands = [...builtinCommands];
  for (const prompt of session.resources?.prompts ?? []) {
    if (!commands.some(command => command.name === `/${prompt.name}`))
      commands.push({ name: `/${prompt.name}`, description: prompt.description, insert: true });
  }
  for (const skill of session.resources?.enabledSkills() ?? []) {
    if (!commands.some(command => command.name === `/${skill.name}`))
      commands.push({ name: `/${skill.name}`, description: skill.description, insert: true });
    commands.push({ name: `/skill:${skill.name}`, description: skill.description, insert: true });
  }
  return commands;
}

import { join } from "node:path";

// Af/Pu/wrn/Zm: callers own the resolved base/project/session identities. The
// local adapter uses .sessions as its project transcript directory.
export const getProjectsDirectory = (base: string) => join(base, "projects");
export const getSessionTranscriptPath = (projectDirectory: string, sessionId: string) => join(projectDirectory, `${sessionId}.jsonl`);
export const getSubagentTranscriptDirectory = (projectDirectory: string, sessionId: string) => join(projectDirectory, sessionId, "subagents");
export const getAgentTranscriptPath = (projectDirectory: string, sessionId: string, agentId: string, subdirectory?: string) =>
  join(getSubagentTranscriptDirectory(projectDirectory, sessionId), subdirectory ?? "", `agent-${agentId}.jsonl`);

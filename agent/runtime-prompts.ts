import { renderExtractedPrompt } from "./extracted-prompts.ts";
import { sourcePrompt } from "./prompt-reconstruction.ts";

const text = (id: string, bindings?: Record<string, string>) => renderExtractedPrompt(id, bindings);
const single = (owner: string, bindings?: Record<string, string>, module?: string) => text(sourcePrompt(owner, module), bindings);

export function planModePrompt(options: { planFile?: string; canWritePlan?: boolean; canExitPlan?: boolean } = {}): string {
  const writable = options.canWritePlan ?? true;
  return [
    single("Bdt", { e: writable ? ", except through write_plan to the session-owned plan file" : "" }),
    text("prompt_8b79aacebed3ca993edd8914"),
    text("prompt_ac2352a48b3ac191c427bd06"),
    writable ? `Save the plan using write_plan${options.planFile ? ` to ${options.planFile}` : ""}.` : "Give the plan in your final response.",
    options.canExitPlan ?? true ? "When the plan is ready, use exit_plan_mode to request the user's approval. A denied request leaves plan mode active." : text("prompt_0496fe3507733528f15d19f2"),
  ].join("\n\n");
}

export type CompactionVariant = "control" | "no_scratchpad" | "no_scratchpad_capped" | "no_scratchpad_keep_asks" | "lean" | "short" | "short_v2" | "capped";
export interface CompactionPromptOptions {
  variant?: CompactionVariant;
  instructions?: string;
  hasTranscript?: boolean;
}

export function compactionPrompt(options: CompactionPromptOptions = {}): string {
  const variant = options.variant ?? "no_scratchpad";
  const analysis = variant === "control";
  const shape = analysis ? "an <analysis> block followed by a <summary> block" : "a <summary> block";
  const provenance = single("LJ");
  const security = single("NJ");
  let instructions: string;
  switch (variant) {
    case "control":
    case "no_scratchpad":
    case "no_scratchpad_capped":
    case "no_scratchpad_keep_asks":
      instructions = single("LEe", {
        'n?" in 2000 words or fewer,":""': variant === "no_scratchpad_capped" ? " in 2000 words or fewer," : "",
        'r?PSn:""': variant === "no_scratchpad_keep_asks" ? single("PSn") : "",
        "e?ASn:NJ": analysis ? single("ASn", { NJ: security }) : security,
        LJ: provenance,
        'e?yWr:""': analysis ? single("yWr") : "",
      });
      break;
    case "lean": instructions = text("prompt_413192dda2ec26ff87ce7563", {
      'e?`\n- the path to the full transcript on disk, which you can open for exact code, output or wording`:""': options.hasTranscript ? text("prompt_d7847ea1f71f6dcddf2cfb89") : "",
    }); break;
    case "short":
    case "short_v2": instructions = single("RSn", { e: single("ESn") + (variant === "short_v2" ? single("PSn") : ""), NJ: security, LJ: provenance }); break;
    case "capped": instructions = single("kWr", { NJ: security, LJ: provenance }); break;
  }
  return single("xSn", { e: shape }) + instructions
    + (options.instructions?.trim() ? `\n\nAdditional Instructions:\n${options.instructions}` : "")
    + text("prompt_85cec642155f1e38e5ca25ad") + text("prompt_b2f89e30b90e84422ea1f8b2", { e: shape });
}

const shellOperations = 'e?`ls, git status, git log, git diff, find${r?", grep":""}, cat, head, tail`:"Get-ChildItem, git status, git log, git diff, Get-Content, Select-Object -First/-Last"';
const shellMutations = 'e?"mkdir, touch, rm, cp, mv, git add, git commit, npm install, pip install":"New-Item, Remove-Item, Copy-Item, Move-Item, git add, git commit, npm install, pip install"';
const planSearch = 'r?`\\`find\\`, \\`grep\\`, and ${Je}`:`${so}, ${Rr}, and ${Je}`';

export function subagentPrompt(kind: "explore" | "plan", options: { tools?: string[]; tagged?: boolean } = {}): string {
  const tools = options.tools ?? ["read", "ls", "glob", "grep"];
  const available = tools.join(", ") || "No tools";
  const bindings: Record<string, string> = {
    s: tools.includes("glob") ? text("prompt_7a80f10c106a982bb7ebde97", { so: "glob" }) : "",
    h: tools.includes("grep") ? text("prompt_415adfe7061ec4ab0eca3b41", { Rr: "grep" }) : "",
    Je: tools.includes("read") ? "read" : "a selected file reader, if advertised",
    n: "bash (unavailable in this read-only agent)",
    [shellOperations]: "not available; use only the advertised read tools",
    [shellMutations]: "any shell execution or filesystem modification",
    [planSearch]: available,
  };
  const body = text(kind === "explore" ? "prompt_a19840c172c5d491e2104af4" : "prompt_032086588dc6278953017228", bindings);
  const wrapper = options.tagged
    ? single("rOs", undefined, "chunk-dxfmgtda.js")
    : text("prompt_cba4c81cdc4b5528c0b963f6");
  const notes = options.tagged
    ? text("prompt_29ca87adfcc9982f69b34e8e", { e: "", qt: "write" })
    : text("prompt_e673883b3d4d6e9f50cd58a2", { h: "", qt: "write" });
  return [body, wrapper, notes,
    `# Local runtime\nThis is a source reconstruction using a Pi model. The upstream product identity is historical prompt text. Available tools: ${available}. Only these advertised tools execute. Tools execute sequentially. No shell, file modifications, nested agents or background jobs are available. Return findings directly to the parent.`,
  ].join("\n\n");
}

export const todoToolPrompt = () => text("prompt_d61d85f71fb93de7598446e8", { dt: "todo" });

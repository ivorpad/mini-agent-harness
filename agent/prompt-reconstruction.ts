import { extractedPrompts, extractedPrompt, renderExtractedPrompt } from "./extracted-prompts.ts";

export interface PromptSection {
  role: string;
  id: string;
  bindings?: Record<string, string>;
  reason: string;
  scope?: "shared" | "session";
  heading?: string;
  bullet?: boolean;
}

export interface LocalMemoryPrompt {
  directory: string;
  indexFile?: string;
  indexLineLimit?: number;
  indexContent?: string;
  readOnly?: boolean;
}

export interface PromptAssemblyOptions {
  profile?: "standard" | "lean" | "tagged" | "tagged-lean";
  outputStyle?: { name: string; prompt: string; keepCodingInstructions?: boolean };
  model?: { id: string; name?: string };
  memory?: LocalMemoryPrompt;
  skillsAvailable?: boolean;
  context?: { automaticCompaction: boolean; rehydratesRecentFiles?: boolean; rehydratesPlan?: boolean; rehydratesSkills?: boolean };
  gates?: {
    communication?: "default" | "detailed" | "turn-updates";
    finalTextOnly?: boolean;
    taskContinuity?: boolean;
    toolParameterJson?: boolean;
    verifiedVsAssumed?: boolean;
    actWithoutRederiving?: boolean;
    deliveringWork?: boolean;
    corrections?: boolean;
    effortGuidance?: boolean;
    writingGuidance?: boolean;
    autonomy?: boolean;
    focus?: boolean;
    sourceModelIdentity?: "fable-5" | "fable-5.1";
    delegation?: "default" | "explicit" | "disabled";
    reducedDelegation?: boolean;
  };
}

const main = "chunk-996thspe.js";
const alternate = "chunk-dxfmgtda.js";
const memoryModule = "chunk-krmqqdbm.js";

export function sourcePrompt(owner: string, module = main): string {
  const matches = extractedPrompts.records.filter(record => record.owner === owner && record.module === module);
  if (matches.length !== 1) throw new Error(`Expected one source literal for ${module}:${owner}, found ${matches.length}`);
  return matches[0]!.id;
}
const text = (id: string, bindings?: Record<string, string>) => renderExtractedPrompt(id, bindings);
const one = (owner: string, module = main, bindings?: Record<string, string>) => text(sourcePrompt(owner, module), bindings);

export const promptReconstructionLimits = [
  "Oun/Aun model and account helpers are resolved input gates, not inferred from model names. Unknown private gates remain off.",
  "YR wrappers a5n/H6n/TRe, Eht hooks, NOe cache ownership and server prompt overrides are not reconstructed by this pure assembler.",
  "Local adapters omit upstream product help, parallel-execution, remote memory, and shell-shortcut claims absent from this runtime.",
  "Output style content and actual runtime model identity are local context additions; upstream model-list and fast-mode claims do not apply.",
] as const;

export function reconstructedSystemSections(tools: string[], options: PromptAssemblyOptions = {}): PromptSection[] {
  const lean = options.profile === "lean" || options.profile === "tagged-lean";
  const tagged = options.profile === "tagged" || options.profile === "tagged-lean";
  const gates = options.gates ?? {};
  const result: PromptSection[] = [];
  const add = (role: string, id: string, bindings?: Record<string, string>, heading?: string, bullet = false) => {
    const record = extractedPrompt(id);
    result.push({ role, id, bindings, heading, bullet,
      scope: ["intro", "lean_body", "system", "doing_tasks", "actions", "tools", "tone"].includes(role) ? "shared" : "session",
      reason: `${record.module}:${record.owner} at ${record.binary_file_start}; selected Oun branch` });
  };
  const addOne = (role: string, owner: string, module = main, bindings?: Record<string, string>, heading?: string) =>
    add(role, sourcePrompt(owner, module), bindings, heading);
  const intro = one(options.outputStyle ? "P8e" : "Run");
  const security = one("kGn", alternate);
  if (lean) {
    if (tagged) addOne("lean_body", "pOs", alternate, { e: options.outputStyle ? intro : one("fOs", alternate), kGn: security, n: "" });
    else addOne("lean_body", "Sun", main, { s: intro, kGn: security, 'Cun(n,"lean")': "", h: "" });
  } else {
    addOne("intro", "Zdr", main, { "e!==null?P8e:Run": intro, kGn: security });
    add("system", "prompt_cdf358ce768ac780852a364f", undefined, "# System", true);
    add("system", "prompt_d27cb031b950bc027ebc0f90", undefined, undefined, true);
    add("system", "prompt_6439679945c52bb9059ee2ba", undefined, undefined, true);
    if (!options.outputStyle || options.outputStyle.keepCodingInstructions) {
      const coding = [
        "prompt_8a616d4ff09d7c947be22245", "prompt_fa4ba9f8087f34b7ecb3f624", "prompt_33afb612ffce46ba44712b83",
        "prompt_5e846fb56ee31e412b357bbc", "prompt_ed257d2be8b270f02708c3cd", "prompt_3af9dda7be834ba61a9fca69",
        "prompt_aee61474554fdb402843bc88", "prompt_6cdf2e1bc1274a826fb44546", "prompt_f8dd9f18330c7942f3e1e1df",
        "prompt_1f70bcccd7d1efeb32a3d6e4", "prompt_536e74838d3d561f65ddff71",
        ...(gates.verifiedVsAssumed ? ["prompt_5dbec6476befa916b6142786"] : []),
      ];
      for (const [index, id] of coding.entries()) add("doing_tasks", id, undefined, index === 0 ? "# Doing tasks" : undefined, true);
    }
    addOne("actions", "our");
    if (tools.includes("todo")) add("tools", "prompt_d823115614fdbf954e532a4d", { n: "todo" }, "# Using your tools", true);
    for (const [index, id] of ["prompt_1c01d38c45b0fbd2e6485def", "prompt_47ade01c731803a538e0a52b", "prompt_aaaec92dc9c8600eedd38956", "prompt_0f74e66447139b90a5adefd4"].entries())
      add("tone", id, undefined, index === 0 ? "# Tone and style" : undefined, true);
  }

  if (tagged) addOne("communication", "jIs", alternate, { e: gates.finalTextOnly ? one("_un") : "" });
  else if (gates.communication === "turn-updates") addOne("communication", "Ddr");
  else if (gates.communication === "detailed") add("communication", "prompt_50f1ac5341f052ba5b6dfe6c", {
    'r?"Your text output is what the user reads; they usually can\'t see your thinking or the raw tool results.":"Your text output is what the user reads between tool calls; they usually can\'t see your thinking or the raw tool results."': text(gates.finalTextOnly ? "prompt_35792a604e344c7ec8fc9c79" : "prompt_b7edd02bbb2cff5843841a8d"),
    'r?_un:""': gates.finalTextOnly ? one("_un") : "",
  });
  else add("communication", lean ? "prompt_d7d4698d6a09ace9631cd953" : "prompt_88d4d559ca6db5f09edcb13a");
  addOne("pronouns", tagged ? "XIs" : "Wdr", tagged ? alternate : main);
  if (lean) addOne("action_caution", tagged ? "YIs" : "Ndr", tagged ? alternate : main);
  if (gates.taskContinuity) addOne("task_continuity", "Fdr");
  if (gates.sourceModelIdentity) addOne("fable_identity", gates.sourceModelIdentity === "fable-5.1" ? "Hdr" : "Bdr");
  if (gates.toolParameterJson) addOne("tool_param_json", "jdr");
  if (tools.includes("task") && !lean && gates.delegation !== "disabled")
    add("session_guidance", gates.delegation === "default" ? "prompt_cd45a78a5cbf5d1fc4bac2d5" : "prompt_728c96e354a3335e485b1c75", { ht: "task" }, "# Session-specific guidance", true);
  if (tools.includes("skill") && options.skillsAvailable !== false)
    add("session_guidance", tagged ? sourcePrompt("QIs", alternate) : "prompt_d47553f2765b2f5a7130f760", { mo: "skill" }, result.at(-1)?.role === "session_guidance" ? undefined : "# Session-specific guidance", true);
  if (options.context?.automaticCompaction ?? true) addOne("context_management", tagged ? "cOs" : "Sur", tagged ? alternate : main);
  if (gates.focus) addOne("focus_mode", tagged ? "uOs" : lean ? "Tur" : "wur", tagged ? alternate : main);
  if (gates.actWithoutRederiving ?? true) addOne("when_to_be_proactive", tagged ? "yOs" : "uur", tagged ? alternate : main);
  if (gates.deliveringWork) addOne("delivering_work", tagged ? "WIs" : "cur", tagged ? alternate : main);
  if (gates.corrections) addOne("corrections", tagged ? "GIs" : "fur", tagged ? alternate : main);
  if (gates.reducedDelegation) addOne("reduced_delegation", "kun", main, { ht: "task" });
  if (gates.effortGuidance) addOne("additional_guidance", "qdr");
  if (gates.writingGuidance && !tagged) addOne("writing_guidance", "Vdr");
  if (gates.autonomy) {
    addOne("autonomy_append", "Jdr");
  }
  return result;
}

export function renderReconstructedSystem(tools: string[], options: PromptAssemblyOptions = {}): string {
  const tagged = options.profile === "tagged" || options.profile === "tagged-lean";
  const sections = reconstructedSystemSections(tools, options);
  const groups: { role: string; scope: string; lines: string[] }[] = [];
  for (const section of sections) {
    let group = groups.at(-1);
    if (!group || group.role !== section.role) { group = { role: section.role, scope: section.scope!, lines: [] }; groups.push(group); }
    if (section.heading) group.lines.push(section.heading);
    const value = text(section.id, section.bindings);
    group.lines.push(section.bullet ? `- ${value}` : value);
  }
  if (options.memory) {
    const position = groups.findIndex(group => group.role === "context_management");
    groups.splice(position < 0 ? groups.length : position, 0, { role: "memory", scope: "session", lines: [renderLocalMemoryPrompt(options.memory)] });
  }
  const rendered = groups.map(group => {
    const value = group.lines.join("\n");
    return tagged && group.scope === "session" ? `<${group.role}>\n${value.trim()}\n</${group.role}>` : value;
  });
  if (options.outputStyle) rendered.push(`# Output Style: ${options.outputStyle.name}\n${options.outputStyle.prompt}`);
  return rendered.join("\n\n");
}

export function renderLocalMemoryPrompt(memory: LocalMemoryPrompt): string {
  const index = memory.indexFile ?? "MEMORY.md";
  const limit = memory.indexLineLimit ?? 200;
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("Memory indexLineLimit must be a positive integer");
  const lines = ["# Memory", "", text("prompt_41d359075ab4af301c89390f", { n: memory.directory, R: memory.readOnly ? text("prompt_87ec485f10c49672a2fbfec0") : "" }), ""];
  if (!memory.readOnly) lines.push(text("prompt_b3bddff760ccf4dd139102d4"), "", text("prompt_7350c9f50f34974c20fae869"), "");
  lines.push(...memoryTypes(), ...memoryExclusions(), "");
  if (!memory.readOnly) lines.push("## How to save memories", "", text("prompt_7526a6e4937a52d68f6ead24"), "", text("prompt_3fa45e6055a65999c37514ec", { s: text("prompt_77520d7a922336c50d155f4b") }), "", ...memoryFrontmatter(), "", text("prompt_3d4a6d4db9f77cdf5c7a1d52", { h: `\`${index}\``, Zu: index }), "", text("prompt_22b1b2ef597598e845b365dd", { Zu: index, NF: String(limit) }), ...memoryMaintenance(), "");
  lines.push(...memoryAccess(), "", ...memoryVerification(), "", ...["prompt_5014ba6cd1677cec667ab8b0", "prompt_b175bff58505cc62f2f2ecc9", "prompt_fc87e2b4fcfba019b9dc0bc4", "prompt_402484dad89d437466309d78"].map(id => text(id)));
  if (memory.indexContent !== undefined) lines.push("", `Memory index (${index}, first ${limit} lines):`, memory.indexContent.split(/\r?\n/).slice(0, limit).join("\n"));
  return lines.join("\n");
}


function memoryTypes(): string[] {
  return [
    text("prompt_14d9bc2cbb042a0c7a709091"),
    "",
    text("prompt_984c48d37da9aa679d34f16a"),
    "",
    text("prompt_a4e35f475c5e3697281fc775"),
    text("prompt_1dd96121b947412716738be4"),
    text("prompt_730450328838984daf5432c2"),
    text("prompt_c6a1d3e38bb217e19a62e263"),
    text("prompt_b2d1a71f2b5f7f306576d5fe"),
    text("prompt_391d769560f9184f568099b8"),
    text("prompt_f426fe6e03653e3681f4fa3c"),
    text("prompt_9dc8905a9604f99c18f20e8b"),
    text("prompt_7fb0d922eb077feac6cc6552"),
    "",
    text("prompt_f61a279016fbca53c2aa6210"),
    text("prompt_32c97d3cd9862bde578338b4"),
    text("prompt_1a6f14316cf4c1c3db27df25"),
    text("prompt_3f6d3470519b30a1d98504f0"),
    text("prompt_1dd96121b947412716738be4"),
    text("prompt_e1c8b81df848b41f5ac39b59"),
    text("prompt_8889dff85926c71cdc67dec7"),
    text("prompt_e280ecf33d751c1fe8816602"),
    text("prompt_31d92bbe34e305b07ef327ac"),
    text("prompt_a04a5d7ab76263f98cd03687"),
    text("prompt_f426fe6e03653e3681f4fa3c"),
    text("prompt_a9295a702a4c8fd03b77e12b"),
    text("prompt_bc92ff24339f4af6be5daad2"),
    "",
    text("prompt_6975800c6053753994d08c54"),
    text("prompt_6a60a7d303c46d791b929b54"),
    "",
    text("prompt_d138d0bde76f7995a568d450"),
    text("prompt_9ed562dea3ca6037527165aa"),
    text("prompt_1a6f14316cf4c1c3db27df25"),
    text("prompt_3f6d3470519b30a1d98504f0"),
    text("prompt_1dd96121b947412716738be4"),
    text("prompt_4f3b85e203b46ed94ae8512f"),
    text("prompt_3f3a82d3dfcf5766cc61ee3f"),
    text("prompt_a71c55fa187fa324a56c6200"),
    text("prompt_668b20a680593e3ed52a3da5"),
    text("prompt_8c937dbb68d7e617bdedee06"),
    text("prompt_f426fe6e03653e3681f4fa3c"),
    text("prompt_0659569e330ffdb316501051"),
    text("prompt_420df622036167101d29ca5a"),
    "",
    text("prompt_73308ca69c46b1135094c0a2"),
    text("prompt_6dcd2bf82be85b5990f01a62"),
    text("prompt_1a6f14316cf4c1c3db27df25"),
    text("prompt_3f6d3470519b30a1d98504f0"),
    text("prompt_1dd96121b947412716738be4"),
    text("prompt_98077de5bb7274a4ad06a1fe"),
    text("prompt_bde20b8a4d33f83f3a0071e7"),
    text("prompt_95f7080e4f98d695e0041ac4"),
    text("prompt_6f551062aa53ace36297309e"),
    text("prompt_f426fe6e03653e3681f4fa3c"),
    text("prompt_1e7784d5b900d033a1f804f9"),
    text("prompt_5ed480d60174979883fd6a02"),
    "",
    text("prompt_85e34ad9cc7944460985f225"),
    text("prompt_b7bc9ce2c5f638eb0fc10bbe"),
    text("prompt_1a6f14316cf4c1c3db27df25"),
    text("prompt_3f6d3470519b30a1d98504f0"),
    text("prompt_9d8969cadbe51d08d9bbb6d0"),
    ""
  ];
}

function memoryExclusions(): string[] {
  return [
    text("prompt_a801bcc3b6f8f8141ce7fc8b"),
    "",
    text("prompt_1ea9ded51c1f6fdf86660d41"),
    text("prompt_30b9c6794b4c77ee732d176d"),
    text("prompt_5038664d84876bdca4f11249"),
    text("prompt_8b6666e41de179e57f7c9399"),
    text("prompt_ddae720848b3c83be110f63d"),
    "",
    text("prompt_b62f4dcca4d0f756eb8512b6")
  ];
}

function memoryAccess(): string[] {
  return [
    text("prompt_6cf763fff79c1455c7a079f7"),
    text("prompt_3e5195894f1175fc5fabe6e8"),
    text("prompt_a4b16863359edf7c6356d513"),
    text("prompt_703fe7236a7094bc9d5afd67"),
    text(sourcePrompt("jnn", memoryModule))
  ];
}

function memoryVerification(): string[] {
  return [
    text("prompt_5c8263d931db8e9250413f51"),
    "",
    text("prompt_60d0604e676097d861f2209b"),
    "",
    text("prompt_5559fc96dbf2e95fef1aa85d"),
    text("prompt_4ae705a7809b8d02bbdf35c5"),
    text("prompt_1fee7d9c095e070bc661ce63"),
    "",
    text("prompt_5a262dc525d5282884a33c69"),
    "",
    text("prompt_68aa78690bd1f872c733f7c9")
  ];
}

function memoryMaintenance(): string[] {
  return [
    text("prompt_2108442349b9b9e57fc635ef"),
    text("prompt_5f84a88aa5e36ed5e7ceca8f"),
    text("prompt_acd3b84386801c6c8cc130a0"),
    text("prompt_51c0870af428951d8935132d")
  ];
}

function memoryFrontmatter(): string[] {
  return ["```markdown", "---", text("prompt_681877a2b29a70a72f4a4a41"), text("prompt_4f5c9b20b94a734a1e85a79f"), "type: {{user, feedback, project, reference}}", "---", "", text("prompt_8249d809804dac4dd6c37116"), "```", ""];
}

// Static source inventory only. Captured JavaScript is parsed, never imported or evaluated.
// The parser workspace supplies existing @babel/parser and @babel/traverse packages.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { createRequire } = require("node:module");

const [archiveArg, parserWorkspaceArg] = process.argv.slice(2);
if (!archiveArg || !parserWorkspaceArg)
  throw Error("Usage: bun scripts/import-claude-reconstruction.cjs <study archive> <workspace with Babel parser/traverse>");
const archive = path.resolve(archiveArg);
const repo = path.resolve(__dirname, "..");
const destination = path.join(repo, "reconstruction/claude-code-2.1.301");
const parserRequire = createRequire(path.resolve(parserWorkspaceArg, "package.json"));
const parser = parserRequire("@babel/parser");
const traverse = parserRequire("@babel/traverse").default;
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const read = file => fs.readFileSync(file, "utf8");
const parse = source => parser.parse(source, { sourceType: "unambiguous", plugins: ["typescript"] });
const readJson = file => JSON.parse(read(file));
const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
const sourceManifest = readJson(path.join(archive, "readable-functions/manifest.json"));
const catalog = readJson(path.join(archive, "extracted-prompts.json"));
if (catalog.records.length !== 692 || catalog.definitions.length !== 268)
  throw Error("Unexpected extraction counts");
const sourceFiles = [];
const definitions = [];
const functionNodes = [];
const dependencies = [];
const coreSelections = [];
const additionalSelections = [];
const additionalMissing = [];
const recoveryConstants = [];
const copyEvidence = (source, relative) => {
  if (relative.split("/").includes("..")) throw Error("Unsafe evidence path");
  const bytes = fs.readFileSync(source);
  const output = path.join(destination, relative);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  // Idempotent exact reimports do not rewrite evidence. Divergence requires inspection.
  if (fs.existsSync(output) && !fs.readFileSync(output).equals(bytes))
    throw Error(`Existing evidence differs; inspect before replacing: ${output}`);
  if (!fs.existsSync(output)) fs.writeFileSync(output, bytes);
  return { path: relative, sha256: hash(bytes), bytes: bytes.length };
};
const metadata = [
  ["readable-functions/manifest.json", "evidence/readable-manifest.json"],
  ["extracted-prompts.json", "evidence/prompt-catalog.json"],
  ["readable-names-main.json", "evidence/readable-names-main.json"],
  ["readable-names-support.json", "evidence/readable-names-support.json"],
  ["v301/manifest.json", "evidence/bun-module-manifest.json"],
].map(([source, output]) => copyEvidence(path.join(archive, source), output));

function addSource(relative, origin, sourceOverride) {
  const evidence = copyEvidence(sourceOverride ?? path.join(archive, "readable-functions", relative), `sources/${relative}.txt`);
  const source = read(path.join(destination, evidence.path));
  const ast = parse(source);
  const unbound = new Map();
  const parents = [];
  traverse(ast, {
    Function: {
      enter(p) {
        const node = p.node;
        let name = node.id?.name;
        if (!name && p.parentPath.isVariableDeclarator()) name = p.parentPath.node.id.name;
        if (!name && (p.isObjectMethod() || p.isClassMethod())) name = node.key?.name;
        const id = `function_${hash(`${relative}:${node.start}:${node.end}`).slice(0, 24)}`;
        const rootSelection = origin.kind === "core" && !parents.length
          ? coreSelections.find(selection => selection.source === evidence.path && selection.readableName === name)
          : null;
        const nodeSelectionIds = parents.length
          ? functionNodes.find(fn => fn.id === parents.at(-1)).originSelectionIds
          : rootSelection ? [rootSelection.id] : origin.selectionIds;
        functionNodes.push({
          id, source: evidence.path, sourceSha256: evidence.sha256, name: name ?? null,
          nodeType: node.type, async: node.async, generator: node.generator,
          readableUtf16Start: node.start, readableUtf16End: node.end,
          readableLine: node.loc.start.line, parentFunctionId: parents.at(-1) ?? null,
          originSelectionIds: nodeSelectionIds,
        });
        parents.push(id);
      },
      exit() { parents.pop(); },
    },
    ReferencedIdentifier(p) {
      if (p.scope.hasBinding(p.node.name, true)) return;
      if (!unbound.has(p.node.name)) unbound.set(p.node.name, []);
      unbound.get(p.node.name).push({
        readableLine: p.node.loc.start.line, readableUtf16Start: p.node.start,
        functionId: parents.at(-1) ?? null,
      });
    },
  });
  const hostNames = new Set(["undefined", "NaN", "Infinity", "Object", "Array", "String", "Number", "Boolean", "RegExp", "Error", "TypeError", "RangeError", "Map", "Set", "WeakMap", "WeakSet", "Promise", "JSON", "Math", "Date", "Symbol", "BigInt", "URL", "URLSearchParams", "AbortController", "AbortSignal", "TextEncoder", "TextDecoder", "Uint8Array", "Buffer", "process", "console", "performance", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "queueMicrotask", "structuredClone", "parseInt", "parseFloat", "encodeURIComponent", "decodeURIComponent", "fetch", "globalThis"]);
  dependencies.push({ source: evidence.path, originSelectionIds: origin.selectionIds,
    unboundReferences: [...unbound].sort(([a], [b]) => a.localeCompare(b)).map(([name, references]) => ({
      name, classification: hostNames.has(name) ? "host-or-language-global" : "omitted-binding",
      meaning: "Lexically unbound in this reading derivative; not proof the original artifact lacks its implementation.", references,
    })),
  });
  sourceFiles.push({ ...evidence, originalReadablePath: relative, ...origin });
}

// Recover exact original core function ranges from the selected module, rather than
// treating formatted derivative positions as positions inside the executable.
const bunManifest = readJson(path.join(archive, "v301/manifest.json"));
const moduleRecords = Array.isArray(bunManifest) ? bunManifest : bunManifest.modules;
const moduleCache = new Map();
function originalCoreLocation(file, originalName) {
  const reading = read(path.join(archive, "reading-room", file));
  const marker = new RegExp(`// ([^\\s:]+):\\d+; original binary byte offset (\\d+)\\s+(?:async )?function\\*? ${originalName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\(`);
  const found = reading.match(marker);
  if (!found) throw Error(`Missing original location ${file}:${originalName}`);
  const module = found[1];
  if (!moduleCache.has(module)) {
    const source = read(path.join(archive, "v301/modules", module));
    moduleCache.set(module, { source, ast: parse(source) });
  }
  const { source, ast } = moduleCache.get(module);
  const node = ast.program.body.find(n => n.type === "FunctionDeclaration" && n.id.name === originalName);
  if (!node) throw Error(`Missing original function ${module}:${originalName}`);
  const binaryStart = Number(found[2]);
  const moduleRow = moduleRecords?.find(x => x.name?.endsWith("/" + module) || x.name === module);
  if (!moduleRow || moduleRow.sha256 !== hash(source)) throw Error(`Module digest mismatch: ${module}`);
  if (moduleRow.ranges.contents.file_offset + Buffer.byteLength(source.slice(0, node.start)) !== binaryStart)
    throw Error(`Core binary location mismatch: ${module}:${originalName}`);
  return { module, moduleSha256: hash(source), utf16Start: node.start, utf16End: node.end,
    binaryFileStart: binaryStart, binaryFileEnd: binaryStart + Buffer.byteLength(source.slice(node.start, node.end)),
    ...(moduleRow ? { archivedModuleRecord: moduleRow.name } : {}),
  };
}
for (const core of sourceManifest.core) {
  const selectionIds = [];
  for (const definition of core.functions) {
    const id = `core_${core.file.replace(/\.js$/, "")}_${definition.function}`;
    selectionIds.push(id);
    coreSelections.push({ id, originalName: definition.function,
      readableName: definition.renames[definition.function], source: `sources/${core.file}.txt`,
      explanation: definition.explanation, namingReason: definition.reason,
      origin: originalCoreLocation(core.file, definition.function),
      gateCoverage: "Original branches retained as source; external helper behavior and live flag values remain unresolved.",
    });
  }
  addSource(core.file, { kind: "core", selectionIds });
}
for (const definition of sourceManifest.promptDefinitions) {
  const location = { module: definition.module, utf16Start: definition.start, utf16End: definition.end };
  definitions.push({ id: definition.id, originalName: definition.owner,
    readableName: definition.readableName, source: `sources/${definition.relative}.txt`, origin: location,
    nodeType: definition.node_type ?? definition.selectionKind ?? "not-supplied",
    category: definition.category, description: definition.description,
    gates: definition.gates ?? [definition.note_on_gates ?? "Runtime activation unverified"],
  });
  addSource(definition.relative, { kind: "prompt-definition", selectionIds: [definition.id] });
}

function moduleScope(module) {
  if (!moduleCache.has(module)) {
    const source = read(path.join(archive, "v301/modules", module));
    moduleCache.set(module, { source, ast: parse(source) });
  }
  const entry = moduleCache.get(module);
  if (!entry.scope) traverse(entry.ast, { Program(p) { entry.scope = p.scope; p.stop(); } });
  return entry;
}
function resolveBinding(module, name, trace = []) {
  if (trace.length > 12) return null;
  const entry = moduleScope(module);
  const binding = entry.scope.getBinding(name);
  if (binding?.path.isImportSpecifier()) {
    const declaration = binding.path.parentPath.node;
    const target = path.basename(declaration.source.value);
    return resolveExport(target, binding.path.node.imported.name, [...trace, { module, local: name, importsFrom: target, imported: binding.path.node.imported.name }]);
  }
  return binding ? { module, name, binding, entry, trace } : null;
}
function resolveExport(module, exportedName, trace) {
  const entry = moduleScope(module);
  for (const declaration of entry.ast.program.body) {
    if (declaration.type !== "ExportNamedDeclaration") continue;
    const specifier = declaration.specifiers?.find(spec => spec.exported?.name === exportedName);
    if (specifier) {
      if (declaration.source) return resolveExport(path.basename(declaration.source.value), specifier.local.name,
        [...trace, { module, reexports: exportedName, from: declaration.source.value }]);
      return resolveBinding(module, specifier.local.name, trace);
    }
    if (declaration.declaration?.id?.name === exportedName) return resolveBinding(module, exportedName, trace);
  }
  return null;
}
function constantText(node) {
  if (node?.type === "StringLiteral") return node.value;
  if (node?.type === "BinaryExpression" && node.operator === "+") {
    const left = constantText(node.left), right = constantText(node.right);
    if (left !== undefined && right !== undefined) return left + right;
  }
  return undefined;
}
const requestedHelpers = [
  ...["b0s", "pCo", "ton", "hl", "fl", "KGn", "Ct", "ml", "St", "Tt"].map(name => ["chunk-dxfmgtda.js", name]),
  ...["Tat", "qun", "TT", "yLo", "LEe", "_Wr"].map(name => ["chunk-996thspe.js", name]),
  ["chunk-khf2ja2v.js", "Oe"],
  ...["cdn", "udn", "hht", "yht", "Z$t", "eUt"].map(name => ["chunk-69x01yat.js", name]),
];
for (const [requestedModule, requestedName] of requestedHelpers) {
  const resolved = resolveBinding(requestedModule, requestedName);
  if (!resolved) { additionalMissing.push({ module: requestedModule, name: requestedName, reason: "No binding resolved within exact module/import/export chain; export-star traversal is outside this bounded search." }); continue; }
  const { module, name, binding, entry, trace } = resolved;
  const node = binding.path.node;
  if (!["FunctionDeclaration", "VariableDeclarator"].includes(node.type)) {
    additionalMissing.push({ module: requestedModule, name: requestedName, reason: `Binding node ${node.type} is outside selected declaration kinds.` }); continue;
  }
  const moduleRow = moduleRecords.find(row => row.name?.endsWith("/" + module));
  if (!moduleRow || moduleRow.sha256 !== hash(entry.source)) throw Error(`Additional module digest mismatch: ${module}`);
  const raw = entry.source.slice(node.start, node.end);
  const binaryStart = moduleRow.ranges.contents.file_offset + Buffer.byteLength(entry.source.slice(0, node.start));
  const id = `additional_${module.replace(/\.js$/, "")}_${name}`;
  const relative = `additional/${module.replace(/\.js$/, "")}/${name}.js`;
  const output = path.join(destination, `sources/${relative}.txt`);
  // Isolate only this declarator. Sibling declarators may have unrelated side effects.
  const code = node.type === "VariableDeclarator" ? `${binding.path.parentPath.node.kind} ${raw};` : raw;
  const bytes = Buffer.from(`// Original source selection. Dependencies omitted. Do not execute.\n// ${module}:${name}; original UTF-16 [${node.start}, ${node.end}).\n${code}\n`);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  if (fs.existsSync(output) && !fs.readFileSync(output).equals(bytes)) throw Error(`Additional evidence differs: ${output}`);
  if (!fs.existsSync(output)) fs.writeFileSync(output, bytes);
  additionalSelections.push({ id, requestedModule, requestedName, originalName: name,
    source: `sources/${relative}.txt`, nodeType: node.type, importTrace: trace,
    origin: { module, moduleSha256: moduleRow.sha256, utf16Start: node.start, utf16End: node.end,
      binaryFileStart: binaryStart, binaryFileEnd: binaryStart + Buffer.byteLength(raw), rawSourceSha256: hash(raw) },
    gates: ["Actual caller gates are retained in selected body; imported helpers and current gate values remain unresolved."],
  });
  addSource(relative, { kind: "additional-original", selectionIds: [id] }, output);
  if (["cdn", "udn", "hht", "yht", "Z$t", "eUt"].includes(requestedName)) {
    const text = constantText(node.init);
    if (text === undefined) throw Error(`Recovery constant not statically reducible: ${name}`);
    recoveryConstants.push({ name: requestedName, text, sourceSelectionId: id, origin: additionalSelections.at(-1).origin });
  }
}
writeJson(path.join(destination, "evidence/recovery-constants.json"), { method: "Only parsed StringLiteral and string concatenation nodes are decoded. No captured code is evaluated.", constants: recoveryConstants });
metadata.push(copyEvidence(path.join(destination, "evidence/recovery-constants.json"), "evidence/recovery-constants.json"));

const runtimeFiles = [];
function visitRuntime(directory) {
  for (const entry of fs.readdirSync(path.join(repo, directory), { withFileTypes: true })) {
    const relative = `${directory}/${entry.name}`;
    if (entry.isDirectory()) visitRuntime(relative);
    else if (entry.isFile() && entry.name.endsWith(".ts")) runtimeFiles.push(relative);
  }
}
for (const directory of ["agent", "models", "tools"]) visitRuntime(directory);
const promptIds = new Set(catalog.records.map(r => r.id));
const runtimeReferences = new Map();
function stringAlternatives(node, scope, seen = new Set()) {
  if (!node) return [];
  if (node.type === "StringLiteral") return [node.value];
  if (node.type === "ConditionalExpression") return [...stringAlternatives(node.consequent, scope, seen), ...stringAlternatives(node.alternate, scope, seen)];
  if (node.type === "Identifier" && !seen.has(node.name)) {
    const binding = scope.getBinding(node.name);
    if (binding?.constant && binding.path.isVariableDeclarator())
      return stringAlternatives(binding.path.node.init, binding.path.scope, new Set([...seen, node.name]));
  }
  return [];
}
const localGuards = (p, source) => {
  const guards = [];
  for (let parent = p.parentPath; parent; parent = parent.parentPath)
    if (parent.isIfStatement() || parent.isConditionalExpression())
      guards.push(source.slice(parent.node.test.start, parent.node.test.end));
  return guards;
};
const runtimeSnapshot = runtimeFiles.sort().map(file => {
  const source = read(path.join(repo, file));
  traverse(parse(source), { StringLiteral(p) {
    if (!promptIds.has(p.node.value)) return;
    if (!runtimeReferences.has(p.node.value)) runtimeReferences.set(p.node.value, []);
    runtimeReferences.get(p.node.value).push({ file, line: p.node.loc.start.line, kind: "literal-id", localGuardExpressions: localGuards(p, source),
      meaning: "Literal reference in runtime source; reachability and upstream semantic parity are not established by this reference alone." });
  }, CallExpression(p) {
    if (!["agent/prompt-reconstruction.ts", "agent/runtime-prompts.ts"].includes(file)) return;
    const name = p.node.callee.name;
    const layout = { sourcePrompt: [0, 1], one: [0, 1], addOne: [1, 2], single: [0, 2] }[name];
    if (!layout) return;
    const owners = stringAlternatives(p.node.arguments[layout[0]], p.scope);
    const modules = stringAlternatives(p.node.arguments[layout[1]], p.scope);
    if (!modules.length) modules.push("chunk-996thspe.js");
    for (const owner of new Set(owners)) for (const module of new Set(modules)) {
      const records = catalog.records.filter(record => record.owner === owner && record.module === module);
      // sourcePrompt itself rejects ambiguous owner lookups; do not invent a choice.
      if (records.length !== 1) continue;
      const id = records[0].id;
      if (!runtimeReferences.has(id)) runtimeReferences.set(id, []);
      runtimeReferences.get(id).push({ file, line: p.node.loc.start.line, kind: "owner-lookup", owner, module,
        localGuardExpressions: localGuards(p, source),
        meaning: `Static owner/module alternative through ${name}; branch activation is not observed.` });
    }
  }});
  return { file, sha256: hash(source) };
});

// These are reviewed local counterparts, not translations of omitted dependencies.
const coreCounterparts = {
  Bsr: ["agent/system-prompt.ts", "buildSystemPrompt", "Builds local project/resource context; full upstream TT/iV/dms context separation, cache and session/storage semantics remain incomplete."],
  hCn: ["agent/permissions.ts", "Permissions.evaluate", "Local deny/ask/allow rules, tool checks, mode handling and approvals exist. Upstream classifier, remote exceptions and complete policy semantics are not reproduced."],
  Pe: ["models/model-runtime.ts", "ModelRuntime", "Explicit Pi model selection replaces upstream environment/gateway precedence."],
  Sd: ["models/model-runtime.ts", "ModelRuntime", "Local model/provider resolution exists; upstream alternate-provider/null model-entry selection is not reproduced."],
  Af: ["agent/session-paths.ts", "getProjectsDirectory", "Pure base/projects path composition is ported; upstream base-directory identity resolution is caller-owned and the local adapter stores sessions under .sessions."],
  Pu: ["agent/session-paths.ts", "getSessionTranscriptPath", "Pure project-directory/session-id.jsonl composition is ported and used by SessionManager; upstream host/project identity resolution remains outside the port."],
  wrn: ["agent/session-paths.ts", "getSubagentTranscriptDirectory", "Pure project/session/subagents composition is ported; local child sessions persist under parent .sessions/<id>/subagents. Upstream base/session resolution differs."],
  Zm: ["agent/session-paths.ts", "getAgentTranscriptPath", "Pure agent-<id>.jsonl composition and explicit optional subdirectory are ported; upstream host-scoped agentTranscriptSubdirs ownership/map is replaced by caller-selected inputs."],
  mPt: ["agent/agent.ts", "Agent.request", "Local model streaming wrapper exists; source fallback exception/wrapper chain is not reproduced."],
  YR: ["agent/prompt-reconstruction.ts", "renderReconstructedSystem", "Local selected sections render with explicit gates; upstream wrapper, hook and cache transformations remain unresolved."],
  Aun: ["agent/prompt-reconstruction.ts", "reconstructedSystemSections", "Local tool/profile/style/gate options exist; upstream private traits and model/account-derived configuration resolution remain unresolved."],
  Oun: ["agent/prompt-reconstruction.ts", "reconstructedSystemSections", "Local standard/lean/tagged branches group preserved sections with explicit flags; private model/account gates, cache ownership and complete source composition remain incomplete."],
  hcr: ["agent/agent-session.ts", "createAgentSession", "Local custom system prompt selection and append behavior exist; coordinator, override middleware and all upstream agent/tool addition precedence remain incomplete."],
  cD: ["agent/agent-session.ts", "AgentSession.prompt", "Local turn lifecycle and hooks exist; original resource ownership, finalization and command state protocols are not a literal port."],
  Hd: ["agent/agent-session.ts", "AgentSession.prompt", "Local rounds, queues, bounded recovery, explicit model fallback and compaction exist; full source cache/memory/continuation protocols and classifier/model delivery semantics remain incomplete."],
};
const coreMappings = coreSelections.map(selection => {
  const counterpart = coreCounterparts[selection.originalName];
  const runtime = counterpart && runtimeSnapshot.find(row => row.file === counterpart[0]);
  return { id: selection.id, source: selection.source,
    status: runtime ? "partial" : "unresolved", preserved: true,
    implementation: runtime ? { file: counterpart[0], symbol: counterpart[1], sourceSha256: runtime.sha256 } : null,
    reason: runtime ? counterpart[2] : "No reviewed runtime counterpart. Preserving a source function does not implement its behavior.",
  };
});
const additionalCounterparts = {
  b0s: ["agent/request-context.ts", "RequestContext.microcompact", "Local old-result compaction uses local messages and transcript references; upstream telemetry, cache and agent bookkeeping are omitted."],
  pCo: ["agent/request-context.ts", "RequestContext.microcompact", "Local eligibility/keep-recent selection exists; upstream message types and token estimator differ."],
  ton: ["agent/request-context.ts", "RequestContext.microcompact", "Local request projection replaces old tool outputs without rewriting full transcript; upstream image/document/attribution behavior is incomplete."],
  hl: ["agent/request-context.ts", "RequestContext.microcompact", "Local eligible tool-call selection corresponds to the selected source role; upstream message and registry identity differ."],
  fl: ["agent/request-context.ts", "RequestContext.microcompact", "Local text-size estimate is not upstream text/image/document/search-result token accounting."],
  Tat: ["agent/resources.ts", "Resources.skillCatalog", "Local skill-catalog budget exists; source account/model-dependent budget helpers are unresolved."],
  qun: ["agent/resources.ts", "Resources.skillCatalog", "Local name-preserving description budget and cap exist; original popularity-based priority, command metadata and special-skill rules are incomplete."],
  TT: ["agent/project-instructions.ts", "projectInstructions", "Local ancestor instruction collection exists; source session caches, reread backoff, remote project context and plugin middleware are incomplete."],
  yLo: ["agent/project-instructions.ts", "projectInstructions", "Local project instructions load from disk; source identity, attached project, session storage and plugin transformations are absent."],
  LEe: ["agent/runtime-prompts.ts", "compactionPrompt", "Explicit local compaction variants bind preserved strings; upstream trigger and runtime control paths are incomplete."],
  _Wr: ["agent/agent-session.ts", "AgentSession.compactHistory", "Local compaction and context rehydration exist; source recent-file/background-agent/shell coverage differs."],
  Oe: ["agent/project-instructions.ts", "projectInstructions", "Local ancestor AGENTS.md/CLAUDE.md modes exist; upstream plugin events, managed scope, filesystem abstraction and telemetry are incomplete."],
  ...Object.fromEntries(["cdn", "udn", "hht", "yht", "Z$t", "eUt"].map(name => [name,
    ["agent/recovery-prompts.ts", `recoveryPrompts.${({ cdn: "invalidToolCall", udn: "invisibleResponse", hht: "outputLimit", yht: "thinkingLimit", "Z$t": "interruptedStream", eUt: "interruptedStreamReplace" })[name]}`,
      "Exact decoded constant text is retained locally; complete source recovery decision gates and delivery semantics remain partial."]])),
};
const additionalMappings = additionalSelections.map(selection => {
  const counterpart = additionalCounterparts[selection.originalName];
  const runtime = counterpart && runtimeSnapshot.find(row => row.file === counterpart[0]);
  return { id: selection.id, source: selection.source, status: runtime ? "partial" : "unresolved", preserved: true,
    implementation: runtime ? { file: counterpart[0], symbol: counterpart[1], sourceSha256: runtime.sha256 } : null,
    reason: runtime ? counterpart[2] : "Original helper or supporting constant retained; no separate reviewed local implementation mapping.",
  };
});
const prompts = catalog.records.map(record => {
  const readableSelections = definitions.filter(definition => definition.origin.module === record.module &&
    definition.origin.utf16Start <= record.utf16_start && definition.origin.utf16End >= record.utf16_end);
  const references = runtimeReferences.get(record.id) ?? [];
  return { id: record.id, category: record.category, owner: record.owner, description: record.description,
    source: { module: record.module, moduleSha256: record.module_sha256,
      rawLiteralSha256: record.raw_literal_sha256, utf16Start: record.utf16_start, utf16End: record.utf16_end,
      binaryFileStart: record.binary_file_start, binaryFileEnd: record.binary_file_end },
    gates: record.gates, expressions: record.expressions, readableDefinitionIds: readableSelections.map(x => x.id),
    catalogDefinitionIndexes: catalog.definitions.flatMap((d, i) => d.record_ids.includes(record.id) ? [i] : []),
    status: references.length ? "partial" : "unresolved", preserved: true, runtimeReferences: references,
    reason: references.length
      ? "Referenced by local runtime adapters. Original caller gates, surrounding branch composition and downstream capability parity remain unverified."
      : "Retained as static evidence. No prompt-ID or statically resolved owner/module reference exists in the scanned agent/models/tools runtime source.",
  };
});
const functionMappings = functionNodes.map(node => {
  const matchingCore = coreSelections.find(core => node.originSelectionIds.includes(core.id) && node.name === core.readableName && !node.parentFunctionId);
  const matchingAdditional = !node.parentFunctionId && additionalSelections.find(selection => node.originSelectionIds.includes(selection.id) && node.name === selection.originalName);
  const coreMapping = (matchingCore && coreMappings.find(item => item.id === matchingCore.id))
    || (matchingAdditional && additionalMappings.find(item => item.id === matchingAdditional.id));
  const linkedPrompts = prompts.filter(prompt => prompt.readableDefinitionIds.some(id => node.originSelectionIds.includes(id)));
  // An outer factory using a fragment does not implement its nested helpers.
  const usage = !node.parentFunctionId && linkedPrompts.some(prompt => prompt.runtimeReferences.length);
  return { functionId: node.id, status: coreMapping?.status ?? (usage ? "partial" : "unresolved"),
    preserved: true, implementation: coreMapping?.implementation ?? null,
    relatedPromptIds: linkedPrompts.map(prompt => prompt.id),
    reason: coreMapping?.reason ?? (usage
      ? "Fragments from this selected factory are referenced by local adapters; the source function body and its complete original gates are not ported."
      : "No reviewed implementation mapping. Nested functions are not inferred implemented from an outer adapter."),
  };
});
const limitations = [
  "This inventories all recovered readable-function files, not every function in the original executable.",
  "Function-node counts are across preserved selections. Overlapping selections and original/readable copies can describe the same original function; this is not a count of distinct original executable functions.",
  "Readable identifiers are inferred. UTF-16 positions in derivatives differ from original module and binary byte positions.",
  "Static preserved text is not an implemented capability or an observed runtime prompt.",
  "Prompt references are source observations, not runtime activation proof. Local implementations are partial unless full branch semantics and dependencies are verified.",
  "Omitted imported bindings, account/remote gates, model-family traits, cache transforms, external storage, hooks and classifier services prevent literal parity.",
  "Source catalog excludes external/project/server prompts and unexamined compressed/native assets.",
];
const manifest = { schemaVersion: 1, version: "2.1.301", artifactSha256: catalog.summary.artifact_sha256,
  statusDefinitions: { implemented: "Reviewed semantic correspondence with required dependencies and validation evidence.", partial: "A reviewed local counterpart or fragment reference exists; upstream behavior is incomplete or unverified.", unresolved: "Static source retained, with no reviewed runtime implementation mapping." },
  summary: { sourceFiles: sourceFiles.length, selectedCoreFunctions: coreSelections.length,
    readablePromptDefinitions: definitions.length, catalogDefinitions: catalog.definitions.length, additionalSourceSelections: additionalSelections.length,
    recoveredFunctionNodes: functionNodes.length, promptFragments: prompts.length },
  metadata, sourceFiles, coreSelections, definitions, additionalSelections, additionalMissing, functionNodes, limitations,
};
writeJson(path.join(destination, "manifest.json"), manifest);
writeJson(path.join(destination, "dependencies.json"), { method: "Babel scope-aware ReferencedIdentifier minus lexical bindings, per reading derivative. Host globals are classified separately; omitted-binding names remain unknown.", sources: dependencies });
writeJson(path.join(destination, "mapping.json"), { runtimeSnapshot, coreFunctions: coreMappings, additionalUnits: additionalMappings, functions: functionMappings, prompts });

const counts = values => Object.fromEntries(["implemented", "partial", "unresolved"].map(status => [status, values.filter(row => row.status === status).length]));
const omitted = new Set(dependencies.flatMap(row => row.unboundReferences.filter(ref => ref.classification === "omitted-binding").map(ref => ref.name)));
const report = `# Source reconstruction status\n\nThis report compares the recovered Claude Code 2.1.301 reading derivatives with the local harness. It records source observations, local counterparts and gaps. It does not claim a literal reproduction of Claude Code.\n\nThe source executable has SHA-256 \`${manifest.artifactSha256}\`. All 263 recovered readable files and ${additionalSelections.length} additional original-source selections are preserved under [reconstruction/claude-code-2.1.301/sources](../reconstruction/claude-code-2.1.301/sources) as inert \`.txt\`. The original reading manifest, catalog and naming maps are retained with SHA-256 digests. Captured JavaScript is parsed for inventory, never imported or evaluated.\n\nThe inventory contains ${coreSelections.length} selected core functions, ${definitions.length} readable prompt definitions and ${functionNodes.length} function nodes across preserved selections, including nested and anonymous functions. Overlapping selections can describe the same original function; this is not a count of distinct executable functions. Some prompt definitions are literal/array/object selections rather than executable functions. All ${prompts.length} prompt records and ${catalog.definitions.length} original catalog selections retain their identities and source coordinates.\n\n| Unit | Implemented | Partial | Unresolved |\n|---|---:|---:|---:|\n${[["Core functions",coreMappings],["Every recovered function node",functionMappings],["Prompt fragments",prompts]].map(([label, rows]) => { const n=counts(rows); return `| ${label} | ${n.implemented} | ${n.partial} | ${n.unresolved} |`; }).join("\n")}\n\n“Partial” means a local counterpart or fragment reference exists. It does not establish upstream branch equivalence. “Unresolved” means static preservation without a reviewed runtime mapping. No unit is marked implemented merely because its text can be rendered.\n\n[manifest.json](../reconstruction/claude-code-2.1.301/manifest.json) lists every recovered function with its readable source positions, containing selection and inferred name. [mapping.json](../reconstruction/claude-code-2.1.301/mapping.json) maps every function and prompt, records gates and unresolved expressions, and pins inspected runtime files by digest. [dependencies.json](../reconstruction/claude-code-2.1.301/dependencies.json) records unbound identifiers and occurrence locations. Its ${omitted.size} distinct omitted-binding names are derivative-local names, not globally unique original functions.\n\nThe core source counterparts and their specific gaps are listed below.\n\n| Original | Local counterpart | Status and gap |\n|---|---|---|\n${coreMappings.map(row => {const selection=coreSelections.find(s=>s.id===row.id); return `| ${selection.originalName} | ${row.implementation ? `\`${row.implementation.file}\` / \`${row.implementation.symbol}\`` : "None reviewed"} | ${row.status}: ${row.reason} |`;}).join("\n")}\n\nLiteral parity still requires the omitted wrappers and imported helpers, actual model/account/feature flags, caller-specific section order and cache boundaries, upstream transcript/storage semantics, permission rule/classifier machinery, hooks, tool schemas and services, and the full queue/retry/fallback/continuation protocols. References in a recovered body prove a dependency is used; they do not recover its behavior. The original executable also contains code and resources outside this selected extraction.\n\nPrompt gates are preserved as source annotations. Their current values were not captured. The local harness deliberately binds its available tools and uses its own model transport; those choices must not be reported as upstream behavior. Any future claim of implementation needs a reviewed source-to-runtime mapping and tests for the applicable branches and failure paths.\n\nRegenerate after runtime edits with \`bun scripts/import-claude-reconstruction.cjs <study archive> <workspace with Babel parser/traverse>\`. Existing evidence is accepted only when byte-identical. Run \`bun test tests/reconstruction-manifest.test.ts\` to check evidence digests, total function/prompt coverage and mapping consistency.\n`;
fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
const additionalReport = `\n## Additional original helpers\n\nThe ${additionalSelections.length} additional selections preserve original function or variable-declarator text from verified module bytes. They supplement the original 263 reading derivatives. Variable selections preserve only the selected declarator, wrapped with its original declaration kind; neighboring declarators are not executed or copied. All requested names resolved; bounded misses: ${additionalMissing.length}.\n\n| Original helper | Local counterpart | Status and gap |\n|---|---|---|\n${additionalMappings.map(row => { const selected = additionalSelections.find(selection => selection.id === row.id); return `| ${selected.requestedName} | ${row.implementation ? `\`${row.implementation.file}\` / \`${row.implementation.symbol}\`` : "None reviewed"} | ${row.status}: ${row.reason} |`; }).join("\n")}\n\nThe six recovery constants are traced from imports in \`chunk-69x01yat.js\` to exports and selected variable declarations in \`chunk-b39hwker.js\`. [recovery-constants.json](../reconstruction/claude-code-2.1.301/evidence/recovery-constants.json) holds decoded text and ranges. Decoding accepts only string literals and string concatenation. The source guard test compares local values with those inert captured declarations; it never executes captured code.\n`;
fs.writeFileSync(path.join(repo, "docs/reconstruction-status.md"), report + additionalReport);
console.log(JSON.stringify({ ...manifest.summary, coreStatuses: counts(coreMappings), functionStatuses: counts(functionMappings), promptStatuses: counts(prompts), distinctOmittedBindings: omitted.size }));

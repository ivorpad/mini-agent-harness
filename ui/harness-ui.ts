import { BoxRenderable, InputRenderable, InputRenderableEvents, ScrollBoxRenderable, TextRenderable,
  type CliRenderer, type KeyEvent, type PasteEvent } from "@opentui/core";
import type { AuthInteraction, AuthPrompt, AuthType } from "@earendil-works/pi-ai";
import type { AgentSession } from "../agent/agent-session.ts";
import { main } from "../index.ts";
import { thinkingLevels } from "../harness-config.ts";
import { ContextPanel } from "./context-panel.ts";
import { ToolCallView } from "./tool-call-view.ts";
import { commandCatalog } from "./command-catalog.ts";
import { permissionModes } from "../agent/permissions.ts";

const color = { background: "#171715", text: "#e5e1d8", muted: "#96948b", accent: "#d88d70", selected: "#343029" };
interface Choice { id: string; description: string; label?: string }
interface Picker {
  title: string; items: Choice[]; selected?: Set<string>; empty?: string;
  choose: (id: string) => void | Promise<void>;
  apply?: (ids: string[]) => Promise<void>;
}

/** Owns terminal focus, completion, selection and Pi's interactive auth callbacks. */
export class HarnessUI {
  readonly input: InputRenderable;
  private readonly layout: BoxRenderable;
  private readonly transcript: ScrollBoxRenderable;
  private readonly menu: BoxRenderable;
  private readonly status: TextRenderable;
  private readonly hint: TextRenderable;
  private readonly secretView: TextRenderable;
  private readonly authInfo: TextRenderable;
  private readonly requestDetails: ScrollBoxRenderable;
  private readonly requestText: TextRenderable;
  private picker?: Picker;
  private index = 0;
  private dismissed = false;
  private busy = false;
  private assistant?: TextRenderable;
  private reply = "";
  private contextPanel?: ContextPanel;
  private auth?: AbortController;
  private pending?: { prompt: AuthPrompt; resolve: (value: string) => void; reject: (error: Error) => void; cleanup: () => void };
  private secret = "";
  private tools = new Map<string, ToolCallView>();
  private readonly unsubscribe: () => void;
  private disposed = false;
  private runtimeAnswer?: (value: string) => void;
  private runtimeCancel?: () => void;

  constructor(private readonly renderer: CliRenderer, private readonly session: AgentSession,
    private readonly openURL: (url: string) => void = url => {
      const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer.exe" : "xdg-open";
      const child = Bun.spawn([command, url], { stdout: "ignore", stderr: "ignore" });
      void child.exited.catch(() => {});
    }) {
    this.layout = new BoxRenderable(renderer, { width: "100%", height: "100%", paddingX: 2, paddingTop: 1, flexDirection: "column" });
    this.transcript = new ScrollBoxRenderable(renderer, { width: "100%", flexGrow: 1, minHeight: 0,
      scrollX: false, stickyScroll: true, stickyStart: "bottom", contentOptions: { gap: 1 } });
    this.layout.add(this.transcript);
    const welcome = new BoxRenderable(renderer, { border: true, borderColor: color.accent, paddingX: 2, paddingY: 1, flexShrink: 0 });
    welcome.add(new TextRenderable(renderer, { content: "✳  Mini Harness", fg: color.accent }));
    welcome.add(new TextRenderable(renderer, { content: session.sessionManager.cwd, fg: color.muted }));
    welcome.add(new TextRenderable(renderer, { content: "Type / for commands · /login to connect Pi · /skills to choose skills", fg: color.text }));
    this.transcript.add(welcome);
    this.requestDetails = new ScrollBoxRenderable(renderer, { width: "100%", height: Math.max(2, Math.floor(renderer.height / 3)), flexShrink: 0, visible: false, scrollX: false });
    this.requestText = new TextRenderable(renderer, { content: "", fg: color.text, flexShrink: 0 });
    this.requestDetails.add(this.requestText); this.layout.add(this.requestDetails);
    this.menu = new BoxRenderable(renderer, { width: "100%", flexShrink: 0, border: ["top"], borderColor: color.accent, paddingX: 1, visible: false });
    this.layout.add(this.menu);
    this.authInfo = new TextRenderable(renderer, { content: "", fg: color.accent, visible: false, flexShrink: 0 });
    this.layout.add(this.authInfo);
    const composer = new BoxRenderable(renderer, { width: "100%", flexShrink: 0, border: ["top", "bottom"], borderColor: "#68645b", paddingY: 1, flexDirection: "row", gap: 1 });
    composer.add(new TextRenderable(renderer, { content: "❯", fg: color.accent, width: 2 }));
    this.input = new InputRenderable(renderer, { id: "prompt", placeholder: "Ask anything, or type / for commands", flexGrow: 1,
      backgroundColor: color.background, focusedBackgroundColor: color.background, textColor: color.text, focusedTextColor: color.text });
    composer.add(this.input);
    this.secretView = new TextRenderable(renderer, { content: "", fg: color.text, flexGrow: 1, visible: false });
    composer.add(this.secretView); this.layout.add(composer);
    this.status = new TextRenderable(renderer, { content: "", fg: color.accent, flexShrink: 0 });
    this.hint = new TextRenderable(renderer, { content: "", fg: color.muted, flexShrink: 0 });
    this.layout.add(this.status); this.layout.add(this.hint); renderer.root.add(this.layout);
    this.input.on(InputRenderableEvents.INPUT, () => { this.dismissed = false; this.index = 0; this.refreshMenu(); });
    this.input.on(InputRenderableEvents.ENTER, (value: string) => { void this.perform(() => this.submit(value)); });
    renderer.keyInput.on("keypress", this.keypress); renderer.keyInput.on("paste", this.paste);
    renderer.on("resize", this.resized);
    this.unsubscribe = session.subscribe(event => {
      if (event.type === "queue") this.refreshStatus();
      if (event.type === "transition") {
        this.notice(`Continuing: ${event.reason}`);
        this.assistant = undefined; this.reply = ""; this.refreshStatus();
      }
      if (event.type === "text_delta") { this.reply += event.text; this.assistantView().content = this.reply; }
      if (event.type === "toolcall_start") {
        if (this.assistant && !this.reply) this.assistant.content = "";
        const view = new ToolCallView(renderer, event.toolName, event.argumentsText);
        this.tools.set(event.toolCallId, view); this.transcript.add(view);
      }
      if (event.type === "toolcall_delta") this.tools.get(event.toolCallId)?.setDetails(event.argumentsText);
      if (event.type === "toolcall_end") {
        const view = this.tools.get(event.toolCall.id);
        view?.setDetails(typeof event.toolCall.arguments.command === "string" ? event.toolCall.arguments.command : JSON.stringify(event.toolCall.arguments, null, 2));
        view?.setStatus("ready");
      }
      if (event.type === "tool_execution_start") this.tools.get(event.toolCallId)?.setStatus("running");
      if (event.type === "tool_execution_end") { this.tools.get(event.toolCallId)?.finish(event.content, event.isError); this.refreshStatus(); }
      if (event.type === "message_end" && event.message.role === "assistant") {
        if (event.message.content) this.assistantView().content = event.message.content;
        if (event.message.toolCalls?.length) { this.assistant = undefined; this.reply = ""; }
      }
    });
    session.setInteraction({
      confirm: async request => (await this.runtimeQuestion(`Allow ${request.tool}?`, JSON.stringify(request.arguments, null, 2), ["Allow once", "Deny"], request.signal)) === "Allow once",
      ask: request => this.runtimeQuestion(request.question, "Choose an answer or type your own response.", request.options, request.signal),
    });
    renderer.on("destroy", () => this.dispose()); this.refreshStatus(); this.input.focus();
  }

  private refreshStatus(): void {
    if (this.disposed) return;
    const state = this.session.agent.state;
    const todos = this.session.todos;
    this.status.content = `${state.model.provider}/${state.model.modelName} · ${this.session.permissions.mode} · ${state.thinkingLevel} · ${this.session.agent.options.tools?.length ?? 0} tools · ${todos.filter(todo => todo.status === "completed").length}/${todos.length} tasks`;
    this.hint.content = this.auth ? "Signing in with Pi · Esc cancel" : this.busy ? `Working… · Enter steer · Alt+Enter follow-up · ${this.session.queueState().steering}/${this.session.queueState().followUps} queued · Esc stop` : "/ commands · Ctrl+K context · Ctrl+C quit";
  }
  private choices(): Choice[] {
    if (this.picker) return this.picker.items.filter(item => `${item.id} ${item.label ?? ""} ${item.description}`.toLowerCase().includes(this.input.value.toLowerCase()));
    if (this.busy || this.auth || this.dismissed || !/^\/\S*$/.test(this.input.value)) return [];
    return commandCatalog(this.session).filter(item => item.name.toLowerCase().includes(this.input.value.toLowerCase())).map(item => ({ id: item.name, description: item.description }));
  }
  private refreshMenu(): void {
    if (this.disposed) return;
    for (const child of this.menu.getChildren()) { this.menu.remove(child); child.destroy(); }
    const choices = this.choices(); this.menu.visible = !!this.picker || choices.length > 0;
    if (!this.menu.visible) { this.refreshStatus(); return; }
    this.index = Math.min(this.index, Math.max(0, choices.length - 1));
    const add = (content: string, fg = color.muted) => this.menu.add(new TextRenderable(this.renderer, { content, fg, height: 1, flexShrink: 0 }));
    add(this.picker?.title ?? "Commands", color.accent);
    if (!choices.length) add(this.picker?.items.length ? "No matches. Try another search." : this.picker?.empty ?? "No items available.");
    const count = Math.max(1, Math.min(7, this.renderer.height - 13));
    const start = Math.max(0, Math.min(this.index - count + 1, choices.length - count));
    for (const [offset, item] of choices.slice(start, start + count).entries()) {
      const index = start + offset;
      const mark = this.picker?.selected ? (this.picker.selected.has(item.id) ? "[x] " : "[ ] ") : "";
      this.menu.add(new TextRenderable(this.renderer, { height: 1, flexShrink: 0, selectable: false,
        content: `${index === this.index ? "❯" : " "} ${mark}${item.label ?? item.id}  ${item.description.replace(/\s+/g, " ")}`,
        fg: index === this.index ? color.text : color.muted, bg: index === this.index ? color.selected : color.background,
        onMouseUp: event => { if (event.button === 0) { event.stopPropagation(); this.index = index; void this.choose(); } } }));
    }
    add(`${choices.length ? `${this.index + 1}/${choices.length} · ` : ""}${this.picker?.selected ? "Space/Enter toggle · Ctrl+S apply" : "↑↓ navigate · Enter choose · Tab complete"} · Esc cancel`);
  }
  private keypress = (key: KeyEvent): void => {
    const consume = () => { key.preventDefault(); key.stopPropagation(); };
    if (key.name === "escape") {
      consume();
      if (this.runtimeCancel) { this.session.abort(); this.runtimeCancel?.(); }
      else if (this.auth) this.cancelAuth(); else if (this.contextPanel) this.contextPanel.close();
      else if (this.picker) this.closePicker(); else if (this.menu.visible) { this.dismissed = true; this.refreshMenu(); }
      else if (this.busy) this.session.abort(); return;
    }
    if (this.pending?.prompt.type === "secret" || this.pending?.prompt.type === "manual_code") {
      consume();
      if (key.name === "return" || key.name === "enter") this.answer(this.secret);
      else if (key.name === "backspace") this.secret = [...this.secret].slice(0, -1).join("");
      else if (key.ctrl && key.name === "u") this.secret = "";
      else if (!key.ctrl && !key.meta && key.sequence && !/[\x00-\x1f\x7f]/.test(key.sequence)) this.secret += key.sequence;
      if (this.pending) this.secretView.content = this.secret ? "•".repeat(Math.min(this.secret.length, 48)) : "Enter secret (hidden)";
      return;
    }
    if (this.busy && !this.runtimeAnswer && !this.auth && key.meta && (key.name === "return" || key.name === "enter")) {
      consume(); void this.perform(() => this.submit(this.input.value, "followUp")); return;
    }
    if (this.contextPanel) return;
    if (key.name === "tab" && key.shift && !this.busy && !this.auth) {
      consume();
      const modes = ["default", "acceptEdits", "plan"] as const;
      const next = modes[(modes.indexOf(this.session.permissions.mode as typeof modes[number]) + 1) % modes.length]!;
      void this.perform(async () => { await this.session.setPermissionMode(next); this.refreshStatus(); }); return;
    }
    if (key.ctrl && key.name === "k" && !this.busy && !this.auth) { consume(); this.openContext(); return; }
    if (this.picker?.apply && key.ctrl && key.name === "s") {
      consume(); const picker = this.picker;
      void this.perform(async () => { await picker.apply!([...picker.selected!]); this.closePicker(); }); return;
    }
    if (!this.menu.visible) return;
    if (key.name === "up" || key.name === "down") {
      consume(); const count = this.choices().length;
      this.index = count ? (this.index + (key.name === "up" ? -1 : 1) + count) % count : 0; this.refreshMenu();
    } else if (key.name === "tab") {
      consume(); const choice = this.choices()[this.index];
      if (choice && !this.picker) { this.input.value = `${choice.id} `; this.refreshMenu(); } else void this.choose();
    } else if (key.name === "return" || key.name === "enter" || (key.name === "space" && this.picker?.selected)) {
      consume();
      if (this.runtimeAnswer && !this.choices().length) this.runtimeAnswer(this.input.value);
      else void this.choose();
    }
  };
  private paste = (event: PasteEvent): void => {
    if (this.pending?.prompt.type !== "secret" && this.pending?.prompt.type !== "manual_code") return;
    event.preventDefault(); event.stopPropagation();
    this.secret += new TextDecoder().decode(event.bytes).replace(/[\r\n]/g, "");
    this.secretView.content = "•".repeat(Math.min(this.secret.length, 48));
  };
  private resized = (): void => { this.requestDetails.height = Math.max(2, Math.floor(this.renderer.height / 3)); this.refreshMenu(); };
  private async choose(): Promise<void> {
    const item = this.choices()[this.index]; if (!item) return;
    if (this.picker?.selected) {
      if (this.picker.selected.has(item.id)) this.picker.selected.delete(item.id); else this.picker.selected.add(item.id);
      this.refreshMenu(); return;
    }
    if (this.picker) { const choose = this.picker.choose; await this.perform(() => choose(item.id)); return; }
    const command = commandCatalog(this.session).find(command => command.name === item.id)!;
    this.input.value = command.insert ? `${item.id} ` : ""; this.refreshMenu();
    if (!command.insert) await this.submit(item.id);
  }
  private showPicker(picker: Picker): void {
    if (this.disposed) return;
    this.picker = picker; this.index = 0; this.input.value = "";
    this.input.placeholder = "Type to filter…"; this.input.focus(); this.refreshMenu();
  }
  private closePicker(): void {
    if (this.disposed) return;
    this.picker = undefined; this.index = 0; this.input.value = "";
    this.input.placeholder = "Ask anything, or type / for commands";
    this.refreshMenu(); this.refreshStatus(); this.input.focus();
  }
  private async perform(action: () => void | Promise<void>): Promise<void> {
    if (this.disposed) return;
    try { await action(); } catch (error) { this.notice(`Error: ${error instanceof Error ? error.message : String(error)}`); }
    this.refreshStatus();
  }
  private notice(content: string): void {
    if (this.disposed) return;
    this.transcript.add(new TextRenderable(this.renderer, { content, fg: color.muted, flexShrink: 0 }));
  }
  private assistantView(): TextRenderable {
    if (!this.assistant) { this.assistant = new TextRenderable(this.renderer, { content: "", fg: color.text, paddingX: 1 }); this.transcript.add(this.assistant); }
    return this.assistant;
  }
  private openContext(): void {
    const task = this.input.value; this.closePicker(); this.input.blur();
    this.contextPanel = new ContextPanel(this.renderer, this.session, () => this.refreshStatus(), () => {
      this.contextPanel = undefined; this.input.value = task; this.input.focus();
    }, task); this.renderer.root.add(this.contextPanel);
  }
  private async submit(value: string, queue: "steer" | "followUp" = "steer"): Promise<void> {
    if (this.runtimeAnswer) { this.runtimeAnswer(value); return; }
    if (this.pending) { this.answer(value); return; }
    if (this.auth || this.contextPanel || !value.trim()) return;
    if (this.busy) {
      if (value.startsWith("/") && !commandCatalog(this.session).some(item => item.insert && value.split(/\s/)[0] === item.name)) {
        this.notice("Wait for the current request to finish before changing controls."); return;
      }
      this.session[queue](value); this.notice(`Queued ${queue === "steer" ? "steering" : "follow-up"}: ${value}`);
      this.input.value = ""; this.refreshStatus(); return;
    }
    this.input.value = ""; this.dismissed = false; this.refreshMenu();
    const [command, ...args] = value.trim().split(/\s+/);
    const runtime = this.session.agent.options.modelRuntime;
    if (command === "/context") { this.openContext(); return; }
    if (command === "/permissions" && !args.length) {
      this.showPicker({ title: "Permissions", items: permissionModes.map(id => ({ id, description: id === "default" ? "Ask before writes and shell commands" : id === "acceptEdits" ? "Allow file edits; ask before shell commands" : id === "plan" ? "Read tools only; writes and shell disabled" : "Skip approvals inside the OS sandbox" })),
        choose: async id => { await main(`/permissions ${id}`, this.session); this.closePicker(); } }); return;
    }
    if (command === "/login") {
      if (args[0]) { await this.loginProvider(args[0], args[1] as AuthType | undefined); return; }
      const saved = await runtime.authStatus();
      this.showPicker({ title: "Sign in with Pi", items: runtime.getProviders().filter(provider => provider.auth.oauth || provider.auth.apiKey?.login)
        .map(provider => ({ id: provider.id, description: `${provider.name}${saved.some(item => item.providerId === provider.id) ? " · signed in" : ""}` })),
        choose: id => this.loginProvider(id) }); return;
    }
    if ((command === "/model" || command === "/models") && !args.length) { this.models(); return; }
    if (command === "/thinking" && !args.length) {
      this.showPicker({ title: "Reasoning effort", items: thinkingLevels.map(id => ({ id, description: id === this.session.agent.state.thinkingLevel ? "current" : "" })),
        choose: async id => { await main(`/thinking ${id}`, this.session); this.closePicker(); } }); return;
    }
    if ((command === "/tools" || command === "/skills") && !args.length) {
      const skills = command === "/skills";
      this.showPicker({ title: skills ? "Skills available to the agent" : "Tools available to the agent",
        items: skills ? (this.session.resources?.skills ?? []).map(skill => ({ id: skill.name, description: skill.description }))
          : this.session.toolCatalog.map(tool => ({ id: tool.name, description: tool.description })),
        selected: new Set(skills ? this.session.resources?.enabledSkills().map(skill => skill.name) : this.session.agent.options.tools?.map(tool => tool.name)),
        empty: "No skills found. Add .agents/skills/<name>/SKILL.md or configure skillPaths.",
        choose: () => {}, apply: ids => skills ? this.session.selectSkills(ids) : this.session.selectTools(ids) }); return;
    }
    if (command === "/logout" && !args.length) {
      this.showPicker({ title: "Sign out of shared Pi credentials", items: (await runtime.authStatus()).map(item => ({ id: item.providerId, description: item.type })),
        choose: async id => { await runtime.logout(id); this.closePicker(); this.notice(`Signed out of ${id} in Pi.`); } }); return;
    }
    this.busy = true; this.refreshMenu(); this.refreshStatus();
    this.notice(`❯ ${value}`); this.reply = ""; this.assistant = undefined; this.tools.clear(); this.assistantView().content = "✳ Working…";
    try { const result = await main(value, this.session); if (!this.disposed && result.content) this.assistantView().content = result.content; }
    catch (error) { if (!this.disposed) this.assistantView().content = `Error: ${error instanceof Error ? error.message : String(error)}`; }
    finally { this.busy = false; this.refreshStatus(); this.refreshMenu(); }
  }
  private models(provider?: string): void {
    const current = this.session.agent.state.model;
    this.showPicker({ title: "Select a model · search provider or name", items: this.session.agent.options.modelRuntime.getModels()
      .filter(model => !provider || model.provider === provider)
      .map(model => ({ id: `${model.provider}/${model.id}`, description: model.provider === current.provider && model.id === current.modelName ? "current" : model.name }))
      .sort((a, b) => Number(b.id.startsWith(`${current.provider}/`)) - Number(a.id.startsWith(`${current.provider}/`))),
      choose: async id => { await main(`/model ${id}`, this.session); this.closePicker(); } });
  }
  private runtimeQuestion(title: string, details: string, choices: string[], signal: AbortSignal): Promise<string> {
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        signal.removeEventListener("abort", cancel); this.runtimeAnswer = undefined; this.runtimeCancel = undefined;
        this.requestDetails.visible = false;
        if (!this.disposed) this.closePicker();
      };
      const answer = (value: string) => { if (!value.trim()) return; cleanup(); resolve(value); };
      const cancel = () => { cleanup(); reject(new Error("Request cancelled")); };
      this.runtimeAnswer = answer; this.runtimeCancel = cancel;
      signal.addEventListener("abort", cancel, { once: true });
      if (signal.aborted) { cancel(); return; }
      this.requestDetails.visible = true; this.requestText.content = details; this.requestDetails.scrollTo(0);
      this.showPicker({ title, items: choices.map(id => ({ id, description: "" })),
        empty: "Type your answer below and press Enter.", choose: answer });
      this.input.placeholder = choices.length ? "Filter choices, or type an answer…" : "Type your answer…";
    });
  }
  private async loginProvider(providerId: string, type?: AuthType): Promise<void> {
    const provider = this.session.agent.options.modelRuntime.getProviders().find(provider => provider.id === providerId);
    if (!provider) { this.notice(`Unknown provider: ${providerId}`); return; }
    const methods: AuthType[] = [...(provider.auth.oauth ? ["oauth" as const] : []), ...(provider.auth.apiKey?.login ? ["api_key" as const] : [])];
    if (!type && methods.length > 1) {
      this.showPicker({ title: `Sign in to ${provider.name}`, items: methods.map(id => ({ id, description: id === "oauth" ? "Sign in through your browser" : "Paste an API key (hidden)" })),
        choose: id => this.loginProvider(providerId, id as AuthType) }); return;
    }
    type ??= methods[0];
    if (!type || !methods.includes(type)) { this.notice(`No ${type ?? "supported"} login for ${providerId}`); return; }
    this.closePicker(); this.auth = new AbortController(); const auth = this.auth;
    this.input.blur(); this.authInfo.visible = true; this.authInfo.content = `Signing in to ${provider.name}…`; this.refreshStatus();
    const interaction: AuthInteraction = {
      signal: auth.signal, prompt: prompt => this.authPrompt(prompt, auth.signal),
      notify: event => {
        if (auth.signal.aborted) return;
        if (event.type === "auth_url") {
          this.authInfo.content = `Open this URL to sign in:\n${event.url}\n${event.instructions ?? "Waiting for browser authorization…"}`;
          try { this.openURL(event.url); } catch { /* The displayed URL remains usable without a browser launcher. */ }
        } else if (event.type === "device_code") {
          this.authInfo.content = `Open ${event.verificationUri}\nEnter code: ${event.userCode}`;
          try { this.openURL(event.verificationUri); } catch { /* URL remains visible. */ }
        } else this.authInfo.content = event.message + (event.type === "info" && event.links ? `\n${event.links.map(link => link.url).join("\n")}` : "");
      },
    };
    let signedIn = false;
    try {
      await this.session.agent.options.modelRuntime.login(providerId, type, interaction);
      signedIn = !auth.signal.aborted;
      if (!auth.signal.aborted) this.notice(`Signed in to ${provider.name} using Pi.`);
    } catch (error) { if (!auth.signal.aborted) this.notice(`Login failed: ${error instanceof Error ? error.message : String(error)}`); }
    finally {
      this.rejectPrompt(new Error("Login ended")); this.auth = undefined; this.authInfo.visible = false;
      this.secret = ""; this.secretView.content = ""; this.secretView.visible = false; this.input.visible = true;
      if (!this.disposed) { this.closePicker(); this.refreshStatus(); }
    }
    if (signedIn && !this.disposed) this.models(providerId);
  }
  private authPrompt(prompt: AuthPrompt, signal: AbortSignal): Promise<string> {
    return new Promise((resolve, reject) => {
      const cancel = () => this.rejectPrompt(new Error("Login cancelled"));
      const cleanup = () => { signal.removeEventListener("abort", cancel); prompt.signal?.removeEventListener("abort", cancel); };
      this.pending = { prompt, resolve, reject, cleanup };
      signal.addEventListener("abort", cancel, { once: true }); prompt.signal?.addEventListener("abort", cancel, { once: true });
      if (signal.aborted || prompt.signal?.aborted) { cancel(); return; }
      this.authInfo.content += `\n${prompt.message}${"placeholder" in prompt && prompt.placeholder ? ` (${prompt.placeholder})` : ""}`; this.input.value = "";
      if (prompt.type === "select") {
        this.showPicker({ title: prompt.message, items: prompt.options.map(option => ({ id: option.id, description: `${option.label} ${option.description ?? ""}` })), choose: id => this.answer(id) });
      } else if (prompt.type === "secret" || prompt.type === "manual_code") {
        this.input.blur(); this.input.visible = false; this.secret = ""; this.secretView.content = "Enter secret (hidden)"; this.secretView.visible = true;
      } else { this.input.visible = true; this.input.placeholder = "Enter response…"; this.input.focus(); }
    });
  }
  private answer(value: string): void {
    const pending = this.pending; if (!pending || !value.trim()) return;
    this.pending = undefined; pending.cleanup(); this.secret = ""; this.secretView.content = "";
    this.secretView.visible = false; this.input.visible = true; this.closePicker(); this.input.blur(); pending.resolve(value);
  }
  private rejectPrompt(error: Error): void {
    const pending = this.pending; this.pending = undefined; if (pending) { pending.cleanup(); pending.reject(error); }
  }
  private cancelAuth(): void {
    this.auth?.abort(); this.rejectPrompt(new Error("Login cancelled")); this.secret = ""; this.secretView.content = ""; this.input.value = "";
  }
  dispose(): void {
    if (this.disposed) return; this.disposed = true;
    this.cancelAuth(); this.contextPanel?.close(); this.session.abort(); this.unsubscribe();
    this.runtimeCancel?.(); this.session.setInteraction(undefined);
    this.renderer.keyInput.off("keypress", this.keypress); this.renderer.keyInput.off("paste", this.paste);
    this.renderer.off("resize", this.resized);
  }
}

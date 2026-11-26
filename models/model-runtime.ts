
import { join } from "node:path";
import { ModelRuntime as PiModelRuntime, getAgentDir } from "@earendil-works/pi-coding-agent";
import { InMemoryCredentialStore, type Api, type Model, type AuthInteraction, type AuthType } from "@earendil-works/pi-ai";
import { completeWithPi } from "./pi-provider.ts";
import { getInstallationId } from "./installation-id.ts";
import { OpenAIOAuth, type Credential, type CredentialStore } from "./openai-oauth.ts";
import type { Message } from "../agent/messages.ts";
import type { ThinkingLevel } from "../agent/types.ts";
import { createProviders, type ModelProvider, type RequestOptions } from "./providers.ts";

export type { Credential };

type AuthData = Record<string, Credential>;

function inMemoryCredentials(auth: AuthData): CredentialStore {
  const store = new InMemoryCredentialStore();
  const initialized = Promise.all(Object.entries(auth).map(([provider, credential]) =>
    store.modify(provider, async () => credential)));
  return {
    async read(provider, options) { await initialized; return store.read(provider, options); },
    async modify(provider, update, options) { await initialized; return store.modify(provider, update, options); },
  };
}

export interface ModelDefinition {
  provider: string;
  modelName: string;
  api: string;
  baseUrl: string;
  thinkingLevelMap?: Partial<Record<ThinkingLevel, string | null>>;
}

interface ModelRuntimeInterface {
  getModel(provider: string, modelName: string): ModelDefinition;
}

export function createModels(): Record<string, ModelDefinition> {
  return {
    "openai/gpt-6.1-sol": {
      provider: "openai",
      modelName: "gpt-6.1-sol",
      api: "openai-responses",
      baseUrl: "https://api.openai.com/v1",
      thinkingLevelMap: { off: null, minimal: null },
    },
    "openai-codex/gpt-6.1-sol": {
      provider: "openai-codex",
      modelName: "gpt-6.1-sol",
      api: "openai-codex-responses",
      baseUrl: "https://chatgpt.com/backend-api",
    },
  };
}

export class ModelRuntime implements ModelRuntimeInterface {
  private pi?: PiModelRuntime;
  private agentDir = getAgentDir();
  private readonly oauth: OpenAIOAuth;
  private readonly models: Record<string, ModelDefinition>;
  private readonly providers: Map<string, ModelProvider>;

  constructor(auth: AuthData, providers = createProviders(), models = createModels(),
    credentials: CredentialStore = inMemoryCredentials(auth)) {
    this.oauth = new OpenAIOAuth(credentials);
    this.models = models;
    this.providers = new Map(providers.map(provider => [provider.id, provider]));
  }

  static fromPi(pi: PiModelRuntime, options: { agentDir?: string } = {}): ModelRuntime {
    const runtime = new ModelRuntime({});
    runtime.pi = pi;
    runtime.agentDir = options.agentDir ?? getAgentDir();
    return runtime;
  }

  static async create(options: {
    agentDir?: string;
  } = {}): Promise<ModelRuntime> {
    const agentDir = options.agentDir ?? getAgentDir();
    return ModelRuntime.fromPi(await PiModelRuntime.create({
      authPath: join(agentDir, "auth.json"),
      modelsPath: join(agentDir, "models.json"),
      allowModelNetwork: false,
      refreshOnCreate: false,
    }), { agentDir });
  }

  getModel(provider: string, modelName: string): ModelDefinition {
    if (this.pi) {
      const model = this.pi.getModel(provider, modelName);
      if (!model) throw new Error(`Unknown model: ${provider}/${modelName}. Use /models to list Pi's catalog.`);
      return { provider: model.provider, modelName: model.id, api: model.api, baseUrl: model.baseUrl };
    }
    const model = this.models[`${provider}/${modelName}`];
    if (!model) {
      throw new Error(`Unknown model: ${provider}/${modelName}`);
    }
    return model;
  }

  async complete(model: ModelDefinition, messages: Message[], options: RequestOptions = {}) {
    if (this.pi) {
      const native = this.pi.getModel(model.provider, model.modelName);
      if (!native) throw new Error(`Unknown Pi model: ${model.provider}/${model.modelName}`);
      return completeWithPi(this.pi, native, messages, options);
    }
    const provider = this.providers.get(model.provider);
    if (!provider) throw new Error(`Provider not implemented: ${model.provider}`);
    const credential = await this.oauth.resolve(model.provider, options.signal);
    return provider.complete(model, messages, credential, options);
  }

  getModels(): readonly Model<Api>[] { return this.pi?.getModels() ?? []; }

  async getAvailableModels(): Promise<readonly Model<Api>[]> {
    return this.pi?.getAvailable() ?? [];
  }

  getProviders() { return this.pi?.getProviders() ?? []; }

  async authStatus() {
    return this.pi?.listCredentials() ?? [];
  }

  async login(provider: string, type: AuthType, interaction: AuthInteraction): Promise<void> {
    if (!this.pi) throw new Error("Login requires a Pi-backed model runtime");
    await this.pi.login(provider, type, interaction, { agentName: "mini-agent-harness",
      getDeviceId: () => getInstallationId(this.agentDir) });
  }

  async logout(provider: string): Promise<void> {
    if (!this.pi) throw new Error("Logout requires a Pi-backed model runtime");
    await this.pi.logout(provider);
  }
}

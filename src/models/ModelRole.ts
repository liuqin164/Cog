export type ModelRoleName = 'memory' | 'reasoning' | 'embedding';

export type ProviderType = 'openai_compatible' | 'anthropic' | 'rule_only' | 'deterministic_local';

export interface ModelRoleConfig {
  role: ModelRoleName;
  provider: ProviderType;
  baseUrl?: string;
  apiKey?: string;
  modelName: string;
  timeoutMs?: number;
  maxTokens?: number;
  jsonMode?: boolean;
  inputType?: string;
  fallback?: ModelRoleName | 'rule_only' | 'deterministic_local';
}

export interface ModelRegistryConfig {
  memory: ModelRoleConfig;
  reasoning: ModelRoleConfig;
  embedding: ModelRoleConfig;
}

export type TextGenerateFn = (system: string, user: string) => Promise<string>;
export type EmbedFn = (text: string) => Promise<number[]>;

export interface ModelTextUsage {
  inputTokens?: number;
  outputTokens?: number;
  estimated?: boolean;
}

export interface ModelUsageHooks {
  beforeGenerate?: (role: 'memory' | 'reasoning') => void;
  onUsage?: (role: 'memory' | 'reasoning', usage: ModelTextUsage) => void;
}

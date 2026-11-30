/** 应用设置的唯一形状与校验：模型是一组配置行，每个功能选择一行；GET 返回完整设置（含 API Key）。 */
import { z } from 'zod';

export const LANGUAGES = ['auto', 'zh-CN', 'en'] as const;
export type AppLanguage = (typeof LANGUAGES)[number];

export const REASONING_EFFORTS = ['none', 'low', 'medium', 'high'] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

export const CONTEXT_WINDOW_MIN_TOKENS = 8_192;
export const CONTEXT_WINDOW_MAX_TOKENS = 2_000_000;
export const DEFAULT_CONTEXT_WINDOW_TOKENS = 131_072;
export const DEFAULT_THEME = 'rose-pine-dawn';
export const DEFAULT_MODEL_ID = 'default';
export const MAX_MODELS = 20;

export const MODEL_FEATURES = ['explain', 'question', 'compaction', 'memoryExtract', 'memoryConsolidate', 'translate'] as const;
export type ModelFeature = (typeof MODEL_FEATURES)[number];

export interface ModelFeatureSettings {
  explain: string;
  question: string;
  compaction: string;
  memoryExtract: string;
  memoryConsolidate: string;
  translate: string;
}

export interface ModelConfig {
  /** 'default' for the built-in row (always models[0]); others are client-generated ids. */
  id: string;
  /** Display name, 0..40 chars after trim; '' lets the UI fall back. */
  name: string;
  /** OpenAI-compatible prefix (usually ends with /v1); '' = not configured. */
  baseUrl: string;
  /** Local single-user app: stored and returned as-is, never logged. */
  apiKey: string;
  model: string;
  contextWindowTokens: number;
  reasoningEffort: ReasoningEffort;
  imageInput: boolean;
  toolCalls: boolean;
}

export interface AppCapabilities {
  contextCompaction: boolean;
  memory: boolean;
  personalization: boolean;
}

export interface AppSettings {
  theme: string;
  language: AppLanguage;
  models: ModelConfig[];
  features: ModelFeatureSettings;
  capabilities: AppCapabilities;
}

export const DEFAULT_MODEL: ModelConfig = {
  id: DEFAULT_MODEL_ID,
  name: '',
  baseUrl: '',
  apiKey: '',
  model: '',
  contextWindowTokens: DEFAULT_CONTEXT_WINDOW_TOKENS,
  reasoningEffort: 'none',
  imageInput: true,
  toolCalls: true,
};

export const DEFAULT_SETTINGS: AppSettings = {
  theme: DEFAULT_THEME,
  language: 'auto',
  models: [{ ...DEFAULT_MODEL }],
  features: {
    explain: DEFAULT_MODEL_ID, question: DEFAULT_MODEL_ID, compaction: DEFAULT_MODEL_ID,
    memoryExtract: DEFAULT_MODEL_ID, memoryConsolidate: DEFAULT_MODEL_ID, translate: DEFAULT_MODEL_ID,
  },
  capabilities: { contextCompaction: true, memory: true, personalization: true },
};

export class SettingsInputError extends Error {}

const modelRowSchema = z.object({
  id: z.string().trim().min(1, '模型标识不能为空。').max(100, '模型标识不能超过 100 个字符。'),
  name: z.string().trim().max(40, '模型名称不能超过 40 个字符。'),
  baseUrl: z.string().trim().max(2_000, '接口地址不能超过 2000 个字符。')
    .refine(value => !value || /^https?:\/\//i.test(value), '接口地址必须是以 http:// 或 https:// 开头的地址。'),
  apiKey: z.string().max(4_000, 'API Key 不能超过 4000 个字符。'),
  model: z.string().trim().max(200, '模型 ID 不能超过 200 个字符。'),
  contextWindowTokens: z.number().int('上下文窗口必须是整数。')
    .min(CONTEXT_WINDOW_MIN_TOKENS, '上下文窗口必须在 8192 到 2000000 之间。')
    .max(CONTEXT_WINDOW_MAX_TOKENS, '上下文窗口必须在 8192 到 2000000 之间。'),
  reasoningEffort: z.enum(REASONING_EFFORTS, { message: '思考强度必须是 none、low、medium、high 之一。' }),
  imageInput: z.boolean('支持图片输入必须是布尔值。'),
  toolCalls: z.boolean('支持工具调用必须是布尔值。'),
}).strict();

const modelsSchema = z.array(modelRowSchema)
  .min(1, '模型列表至少需要保留一个模型。')
  .max(MAX_MODELS, '模型数量不能超过 20 个。');

const patchSchema = z.object({
  theme: z.string().trim().max(100, '主题名称不能超过 100 个字符。').min(1, '主题名称不能为空。').optional(),
  language: z.enum(LANGUAGES, { message: '界面语言必须是 auto、zh-CN、en 之一。' }).optional(),
  models: modelsSchema.optional(),
  features: z.object({
    explain: z.string().trim().min(1, '讲解模型不能为空。'),
    question: z.string().trim().min(1, '提问模型不能为空。'),
    compaction: z.string().trim().min(1, '上下文压缩模型不能为空。'),
    memoryExtract: z.string().trim().min(1, '记忆提取模型不能为空。'),
    memoryConsolidate: z.string().trim().min(1, '记忆整理模型不能为空。'),
    translate: z.string().trim().min(1, '翻译模型不能为空。'),
  }).partial().strict().optional(),
  capabilities: z.object({
    contextCompaction: z.boolean('上下文压缩必须是布尔值。'),
    memory: z.boolean('学习记忆开关必须是布尔值。'),
    personalization: z.boolean('个性化开关必须是布尔值。'),
  }).partial().strict().optional(),
}).strict();

export type SettingsPatch = {
  theme?: string;
  language?: AppLanguage;
  models?: ModelConfig[];
  features?: Partial<ModelFeatureSettings>;
  capabilities?: Partial<AppSettings['capabilities']>;
};

function validateModelList(models: ModelConfig[]): void {
  if (models[0]?.id !== DEFAULT_MODEL_ID) throw new SettingsInputError('默认模型必须位于模型列表第一位。');
  const seen = new Set<string>();
  for (const row of models) {
    if (seen.has(row.id)) throw new SettingsInputError('模型标识不能重复。');
    seen.add(row.id);
  }
}

export function parseSettingsPatch(value: unknown): SettingsPatch {
  const parsed = patchSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path.join('.');
    throw new SettingsInputError(`设置无效：${path ? `${path}：` : ''}${issue?.message ?? '字段不正确。'}`);
  }
  const patch = parsed.data as SettingsPatch;
  if (patch.models) validateModelList(patch.models);
  return patch;
}

function normalizeModelRow(value: unknown, index: number): ModelConfig | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const rawId = typeof row['id'] === 'string' ? row['id'].trim().slice(0, 100) : '';
  const id = index === 0 ? DEFAULT_MODEL_ID : rawId === DEFAULT_MODEL_ID ? '' : rawId;
  if (!id) return null;
  const contextWindow = Number(row['contextWindowTokens']);
  return {
    id,
    name: typeof row['name'] === 'string' ? row['name'].trim().slice(0, 40) : '',
    baseUrl: typeof row['baseUrl'] === 'string' ? row['baseUrl'].trim().slice(0, 2_000) : '',
    apiKey: typeof row['apiKey'] === 'string' ? row['apiKey'].slice(0, 4_000) : '',
    model: typeof row['model'] === 'string' ? row['model'].trim().slice(0, 200) : '',
    contextWindowTokens: Number.isInteger(contextWindow) && contextWindow >= CONTEXT_WINDOW_MIN_TOKENS
      && contextWindow <= CONTEXT_WINDOW_MAX_TOKENS ? contextWindow : DEFAULT_CONTEXT_WINDOW_TOKENS,
    reasoningEffort: (REASONING_EFFORTS as readonly string[]).includes(String(row['reasoningEffort']))
      ? row['reasoningEffort'] as ReasoningEffort : 'none',
    imageInput: row['imageInput'] !== false,
    toolCalls: row['toolCalls'] !== false,
  };
}

/** 校验并修补存储里读出的设置（旧形状/损坏字段回退默认值，不阻塞启动）。 */
export function normalizeSettings(value: unknown): AppSettings {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const theme = typeof raw['theme'] === 'string' && raw['theme'].trim() ? raw['theme'].trim().slice(0, 100) : DEFAULT_THEME;
  const language = (LANGUAGES as readonly string[]).includes(String(raw['language'])) ? raw['language'] as AppLanguage : 'auto';

  const rawModels = Array.isArray(raw['models']) ? raw['models'] : [];
  const seen = new Set<string>();
  const models = rawModels
    .slice(0, MAX_MODELS)
    .map((row, index) => normalizeModelRow(row, index))
    .filter((row): row is ModelConfig => {
      if (!row || seen.has(row.id)) return false;
      seen.add(row.id);
      return true;
    });
  if (!models.length || models[0].id !== DEFAULT_MODEL_ID) models.unshift({ ...DEFAULT_MODEL });
  if (models.length > MAX_MODELS) models.length = MAX_MODELS;
  const ids = new Set(models.map(row => row.id));

  const rawFeatures = raw['features'] && typeof raw['features'] === 'object' ? raw['features'] as Record<string, unknown> : {};
  const pick = (key: ModelFeature): string => {
    const value = rawFeatures[key];
    return typeof value === 'string' && ids.has(value) ? value : DEFAULT_MODEL_ID;
  };
  const capabilityValue = raw['capabilities'] && typeof raw['capabilities'] === 'object'
    ? raw['capabilities'] as Record<string, unknown> : {};
  return {
    theme,
    language,
    models,
    features: {
      explain: pick('explain'), question: pick('question'), compaction: pick('compaction'),
      memoryExtract: pick('memoryExtract'), memoryConsolidate: pick('memoryConsolidate'), translate: pick('translate'),
    },
    capabilities: {
      contextCompaction: capabilityValue['contextCompaction'] !== false,
      memory: capabilityValue['memory'] !== false,
      personalization: capabilityValue['personalization'] !== false,
    },
  };
}

/** 深度合并部分更新：模型列表整体替换，功能引用在替换后回退到默认模型。 */
export function mergeSettings(current: AppSettings, patch: SettingsPatch): AppSettings {
  const models = patch.models ? patch.models.map(row => ({ ...row })) : current.models;
  const features: ModelFeatureSettings = { ...current.features };
  if (patch.features) {
    for (const feature of MODEL_FEATURES) {
      const id = patch.features[feature];
      if (id === undefined) continue;
      if (!models.some(row => row.id === id)) throw new SettingsInputError('功能模型必须引用已有的模型。');
      features[feature] = id;
    }
  }
  for (const feature of MODEL_FEATURES) {
    if (!models.some(row => row.id === features[feature])) features[feature] = DEFAULT_MODEL_ID;
  }
  return {
    theme: patch.theme ?? current.theme,
    language: patch.language ?? current.language,
    models,
    features,
    capabilities: { ...current.capabilities, ...(patch.capabilities ?? {}) },
  };
}

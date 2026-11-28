/** 应用设置的唯一形状与校验：接口存储服务端字段，GET 只暴露 apiKeySet。 */
import { z } from 'zod';

export const LANGUAGES = ['auto', 'zh-CN', 'en'] as const;
export type AppLanguage = (typeof LANGUAGES)[number];

export const REASONING_EFFORTS = ['none', 'low', 'medium', 'high'] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

export const CONTEXT_WINDOW_MIN_TOKENS = 8_192;
export const CONTEXT_WINDOW_MAX_TOKENS = 2_000_000;
export const DEFAULT_CONTEXT_WINDOW_TOKENS = 131_072;
export const DEFAULT_THEME = 'rose-pine-dawn';

export const MODEL_FEATURES = ['explain', 'question', 'compaction'] as const;
export type ModelFeature = (typeof MODEL_FEATURES)[number];

export interface ModelFeatureSettings {
  explain: string;
  question: string;
  compaction: string;
}

export interface ModelSettings {
  /** OpenAI 兼容前缀（通常以 /v1 结尾）；空串表示未配置。 */
  baseUrl: string;
  /** 仅服务端保存，任何响应都不返回。 */
  apiKey: string;
  model: string;
  contextWindowTokens: number;
  reasoningEffort: ReasoningEffort;
  features: ModelFeatureSettings;
}

export interface CapabilitySettings {
  imageInput: boolean;
  toolCalls: boolean;
  contextCompaction: boolean;
}

export interface AppSettings {
  theme: string;
  language: AppLanguage;
  model: ModelSettings;
  capabilities: CapabilitySettings;
}

/** GET /api/settings 的形状：apiKey 换成 apiKeySet。 */
export interface PublicAppSettings extends Omit<AppSettings, 'model'> {
  model: Omit<ModelSettings, 'apiKey'> & { apiKeySet: boolean };
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: DEFAULT_THEME,
  language: 'auto',
  model: {
    baseUrl: '',
    apiKey: '',
    model: '',
    contextWindowTokens: DEFAULT_CONTEXT_WINDOW_TOKENS,
    reasoningEffort: 'none',
    features: { explain: '', question: '', compaction: '' },
  },
  capabilities: { imageInput: true, toolCalls: true, contextCompaction: true },
};

export class SettingsInputError extends Error {}

const modelPatch = z.object({
  baseUrl: z.string().trim().max(2_000).refine(value => !value || /^https?:\/\//i.test(value), '接口地址必须是以 http:// 或 https:// 开头的地址。').optional(),
  apiKey: z.string().trim().max(4_000).optional(),
  // 前端可能把 GET 结果整体回传：接受但忽略。
  apiKeySet: z.boolean().optional(),
  model: z.string().trim().max(200).optional(),
  contextWindowTokens: z.number().int().min(CONTEXT_WINDOW_MIN_TOKENS).max(CONTEXT_WINDOW_MAX_TOKENS).optional(),
  reasoningEffort: z.enum(REASONING_EFFORTS).optional(),
  features: z.object({
    explain: z.string().trim().max(200),
    question: z.string().trim().max(200),
    compaction: z.string().trim().max(200),
  }).partial().optional(),
}).strict();

const patchSchema = z.object({
  theme: z.string().trim().max(100).min(1).optional(),
  language: z.enum(LANGUAGES).optional(),
  model: modelPatch.optional(),
  capabilities: z.object({ imageInput: z.boolean(), toolCalls: z.boolean(), contextCompaction: z.boolean() }).partial().strict().optional(),
}).strict();

export type SettingsPatch = {
  theme?: string;
  language?: AppLanguage;
  model?: {
    baseUrl?: string;
    apiKey?: string;
    apiKeySet?: boolean;
    model?: string;
    contextWindowTokens?: number;
    reasoningEffort?: ReasoningEffort;
    features?: Partial<ModelFeatureSettings>;
  };
  capabilities?: Partial<CapabilitySettings>;
};

export function parseSettingsPatch(value: unknown): SettingsPatch {
  const parsed = patchSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path.join('.');
    throw new SettingsInputError(`设置无效：${path ? `${path}：` : ''}${issue?.message ?? '字段不正确。'}`);
  }
  return parsed.data as SettingsPatch;
}

/** 校验并修补存储里读出的设置（损坏字段回退默认值，不阻塞启动）。 */
export function normalizeSettings(value: unknown): AppSettings {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const modelValue = raw.model && typeof raw.model === 'object' ? raw.model as Record<string, unknown> : {};
  const featureValue = modelValue.features && typeof modelValue.features === 'object'
    ? modelValue.features as Record<string, unknown> : {};
  const capabilityValue = raw.capabilities && typeof raw.capabilities === 'object'
    ? raw.capabilities as Record<string, unknown> : {};
  const theme = typeof raw.theme === 'string' && raw.theme.trim() ? raw.theme.trim().slice(0, 100) : DEFAULT_THEME;
  const language = (LANGUAGES as readonly string[]).includes(String(raw.language)) ? raw.language as AppLanguage : 'auto';
  const contextWindow = Number(modelValue.contextWindowTokens);
  const effort = (REASONING_EFFORTS as readonly string[]).includes(String(modelValue.reasoningEffort))
    ? modelValue.reasoningEffort as ReasoningEffort : 'none';
  return {
    theme,
    language,
    model: {
      baseUrl: typeof modelValue.baseUrl === 'string' ? modelValue.baseUrl.trim().slice(0, 2000) : '',
      apiKey: typeof modelValue.apiKey === 'string' ? modelValue.apiKey.trim().slice(0, 4000) : '',
      model: typeof modelValue.model === 'string' ? modelValue.model.trim().slice(0, 200) : '',
      contextWindowTokens: Number.isInteger(contextWindow) && contextWindow >= CONTEXT_WINDOW_MIN_TOKENS && contextWindow <= CONTEXT_WINDOW_MAX_TOKENS
        ? contextWindow : DEFAULT_CONTEXT_WINDOW_TOKENS,
      reasoningEffort: effort,
      features: {
        explain: typeof featureValue.explain === 'string' ? featureValue.explain.trim().slice(0, 200) : '',
        question: typeof featureValue.question === 'string' ? featureValue.question.trim().slice(0, 200) : '',
        compaction: typeof featureValue.compaction === 'string' ? featureValue.compaction.trim().slice(0, 200) : '',
      },
    },
    capabilities: {
      imageInput: capabilityValue.imageInput !== false,
      toolCalls: capabilityValue.toolCalls !== false,
      contextCompaction: capabilityValue.contextCompaction !== false,
    },
  };
}

/** 深度合并部分更新：嵌套对象逐键合并，数组与标量整体替换。 */
export function mergeSettings(current: AppSettings, patch: SettingsPatch): AppSettings {
  return {
    theme: patch.theme ?? current.theme,
    language: patch.language ?? current.language,
    model: {
      ...current.model,
      ...(patch.model?.baseUrl === undefined ? {} : { baseUrl: patch.model.baseUrl }),
      ...(patch.model?.apiKey === undefined ? {} : { apiKey: patch.model.apiKey }),
      ...(patch.model?.model === undefined ? {} : { model: patch.model.model }),
      ...(patch.model?.contextWindowTokens === undefined ? {} : { contextWindowTokens: patch.model.contextWindowTokens }),
      ...(patch.model?.reasoningEffort === undefined ? {} : { reasoningEffort: patch.model.reasoningEffort }),
      features: { ...current.model.features, ...(patch.model?.features ?? {}) },
    },
    capabilities: { ...current.capabilities, ...(patch.capabilities ?? {}) },
  };
}

/** 接口响应形状：绝不包含 apiKey。 */
export function publicSettings(settings: AppSettings): PublicAppSettings {
  const { apiKey, ...model } = settings.model;
  return { ...settings, model: { ...model, apiKeySet: Boolean(apiKey) } };
}

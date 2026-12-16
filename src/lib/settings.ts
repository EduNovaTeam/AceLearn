/** 应用设置的唯一形状与校验：模型是一组配置行，每个功能选择一行；GET 返回完整设置（含 API Key）。 */
import { z } from 'zod';
import { UI_FONT_SIZE, isUiFontSize } from './ui-font-size';
import { defaultShortcuts, validOverrides, type ShortcutOverrides } from './shortcuts';

const mac = process.platform === 'darwin';
const shortcutDefaults = defaultShortcuts(mac);
const shortcutSchema = z.custom<ShortcutOverrides>(value => validOverrides(value, shortcutDefaults, mac), '快捷键无效或与其他操作冲突。');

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

/**
 * 「设置 → 对话」各项的取值范围（前端 frontend/src/lib/learning/chat-settings.js 的 CHAT_LIMITS 与之一致）。
 * 服务端按这里的上限校验请求，按用户当前的设置组装上下文。
 */
export const CHAT_LIMITS = {
  contextPages: { min: 0, max: 20 },
  screenshots: { min: 1, max: 10 },
  quotes: { min: 1, max: 20 },
  agentRounds: { min: 1, max: 10 },
} as const;

export interface ChatSettings {
  /** 提问时随聚焦页一起发送它前面几页的文字（课件上下文）。 */
  pagesBefore: number;
  /** 提问时随聚焦页一起发送它后面几页的文字。 */
  pagesAfter: number;
  /** 按需读取页图的范围，不超过对应文字范围。 */
  imagesBefore: number;
  imagesAfter: number;
  /** 每个问题最多附带的截图张数。 */
  maxScreenshots: number;
  /** 每个问题最多附带的引用条数。 */
  maxQuotes: number;
  /** 每次提问的模型调用轮数，包含最后一轮直接回答。 */
  maxAgentRounds: number;
}

export const DEFAULT_CHAT_SETTINGS: ChatSettings = { pagesBefore: 5, pagesAfter: 5, imagesBefore: 0, imagesAfter: 0, maxScreenshots: 3, maxQuotes: 4, maxAgentRounds: 2 };

/**
 * 「设置 → 阅读」：学习区显示哪些栏、Markdown 文档按几级标题划分（frontend/src/lib/learning/reading-settings.js 与之一致），
 * 以及启动时是否回到上次关闭时停留的会话（「设置 → 通用」）、课件是否按主题配色显示（「设置 → 个性化」）。
 */
export const MARKDOWN_HEADING_DEPTH = { min: 1, max: 6 } as const;

export interface ReadingSettings {
  /** 显示左侧的每页讲解栏。 */
  showExplanation: boolean;
  /** 显示右侧的对话栏。 */
  showChat: boolean;
  /** Markdown 文档的聚焦与讲解按 1～N 级标题划分。 */
  markdownHeadingDepth: number;
  /** 启动时打开上次关闭时停留的会话（停在新建会话页时不跳转）。 */
  restoreLastSession: boolean;
  /** PDF / PPT / Word 课件按当前主题的底色与文字色显示（BETA）。 */
  themedDocuments: boolean;
  /** 翻译时跳过整段纯公式：KaTeX / MathML 与明确的 LaTeX 片段始终受保护，这个开关只额外跳过没有说明文字的纯公式。 */
  filterFormula: boolean;
}

export const DEFAULT_READING_SETTINGS: ReadingSettings = {
  showExplanation: true, showChat: true, markdownHeadingDepth: 3, restoreLastSession: false, themedDocuments: false,
  filterFormula: true,
};

/**
 * 「设置 → 搜索」：联网搜索。总开关关闭时 web_search 不作为工具提供给模型；开启时按 order 从上到下，依次用填了
 * API Key 的服务搜索，出错就换下一个（frontend/src/lib/learning/search-settings.js 与之一致）。
 */
export const SEARCH_PROVIDERS = ['bocha', 'tavily', 'brave', 'exa', 'deepseek'] as const;
export type SearchProviderId = (typeof SEARCH_PROVIDERS)[number];
export const SEARCH_MAX_RESULTS = { min: 1, max: 10 } as const;

export interface SearchSettings {
  /** 总开关：关闭时搜索不作为工具提供给模型。 */
  enabled: boolean;
  /** 尝试顺序：全部服务各出现一次，从上到下回退；没填 API Key 的服务跳过。 */
  order: SearchProviderId[];
  /** 每次搜索最多返回的结果条数。 */
  maxResults: number;
  /** 各服务的 API Key：本地单用户应用，原样存储与返回，不写日志。 */
  keys: Record<SearchProviderId, string>;
}

export const DEFAULT_SEARCH_SETTINGS: SearchSettings = {
  enabled: false,
  order: [...SEARCH_PROVIDERS],
  maxResults: 5,
  keys: { bocha: '', tavily: '', brave: '', exa: '', deepseek: '' },
};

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
  hoverHints: boolean;
  uiFontSize: number;
  shortcuts: ShortcutOverrides;
  models: ModelConfig[];
  features: ModelFeatureSettings;
  capabilities: AppCapabilities;
  chat: ChatSettings;
  reading: ReadingSettings;
  search: SearchSettings;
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
  hoverHints: true,
  uiFontSize: UI_FONT_SIZE.default,
  shortcuts: {},
  models: [{ ...DEFAULT_MODEL }],
  features: {
    explain: DEFAULT_MODEL_ID, question: DEFAULT_MODEL_ID, compaction: DEFAULT_MODEL_ID,
    memoryExtract: DEFAULT_MODEL_ID, memoryConsolidate: DEFAULT_MODEL_ID, translate: DEFAULT_MODEL_ID,
  },
  capabilities: { contextCompaction: true, memory: true, personalization: true },
  chat: { ...DEFAULT_CHAT_SETTINGS },
  reading: { ...DEFAULT_READING_SETTINGS },
  search: { ...DEFAULT_SEARCH_SETTINGS, order: [...DEFAULT_SEARCH_SETTINGS.order], keys: { ...DEFAULT_SEARCH_SETTINGS.keys } },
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

const chatNumber = (range: { readonly min: number; readonly max: number }, message: string) =>
  z.number(message).int(message).min(range.min, message).max(range.max, message);

const searchKey = z.string().max(4_000, 'API Key 不能超过 4000 个字符。');

const patchSchema = z.object({
  theme: z.string().trim().max(100, '主题名称不能超过 100 个字符。').min(1, '主题名称不能为空。').optional(),
  language: z.enum(LANGUAGES, { message: '界面语言必须是 auto、zh-CN、en 之一。' }).optional(),
  hoverHints: z.boolean('悬浮提示必须是布尔值。').optional(),
  uiFontSize: z.custom<number>(isUiFontSize, '界面文字大小必须在 12 到 16 之间，最多保留两位小数。').optional(),
  shortcuts: shortcutSchema.optional(),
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
  chat: z.object({
    pagesBefore: chatNumber(CHAT_LIMITS.contextPages, '聚焦页之前的页数必须是 0 到 20 之间的整数。'),
    pagesAfter: chatNumber(CHAT_LIMITS.contextPages, '聚焦页之后的页数必须是 0 到 20 之间的整数。'),
    imagesBefore: z.number().int().nonnegative(),
    imagesAfter: z.number().int().nonnegative(),
    maxScreenshots: chatNumber(CHAT_LIMITS.screenshots, '每个问题的截图上限必须是 1 到 10 之间的整数。'),
    maxQuotes: chatNumber(CHAT_LIMITS.quotes, '每个问题的引用上限必须是 1 到 20 之间的整数。'),
    maxAgentRounds: chatNumber(CHAT_LIMITS.agentRounds, 'Agent 最大调用轮数必须是 1 到 10 之间的整数。'),
  }).partial().strict().optional(),
  reading: z.object({
    showExplanation: z.boolean('显示讲解栏必须是布尔值。'),
    showChat: z.boolean('显示对话栏必须是布尔值。'),
    markdownHeadingDepth: chatNumber(MARKDOWN_HEADING_DEPTH, 'Markdown 标题层级必须是 1 到 6 之间的整数。'),
    restoreLastSession: z.boolean('启动时恢复上次的会话必须是布尔值。'),
    themedDocuments: z.boolean('课件使用主题配色必须是布尔值。'),
    filterFormula: z.boolean('翻译时过滤公式必须是布尔值。'),
  }).partial().strict().optional(),
  search: z.object({
    enabled: z.boolean('联网搜索开关必须是布尔值。'),
    order: z.array(z.enum(SEARCH_PROVIDERS, { message: '搜索服务必须是 bocha、tavily、brave、exa、deepseek 之一。' }))
      .refine(order => order.length === SEARCH_PROVIDERS.length && new Set(order).size === order.length,
        '搜索服务的顺序必须恰好包含每个服务一次。'),
    maxResults: chatNumber(SEARCH_MAX_RESULTS, '每次搜索的结果条数必须是 1 到 10 之间的整数。'),
    keys: z.object({
      bocha: searchKey, tavily: searchKey, brave: searchKey, exa: searchKey, deepseek: searchKey,
    }).partial().strict(),
  }).partial().strict().optional(),
}).strict();

export type SettingsPatch = {
  theme?: string;
  language?: AppLanguage;
  hoverHints?: boolean;
  uiFontSize?: number;
  shortcuts?: ShortcutOverrides;
  models?: ModelConfig[];
  features?: Partial<ModelFeatureSettings>;
  capabilities?: Partial<AppSettings['capabilities']>;
  chat?: Partial<ChatSettings>;
  reading?: Partial<ReadingSettings>;
  search?: Partial<Omit<SearchSettings, 'keys'>> & { keys?: Partial<SearchSettings['keys']> };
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

function imageRange(value: unknown, textRange: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? Math.min(value, textRange) : 0;
}

/** 存储里读出的一项对话设置：不是范围内的整数时回退默认值。 */
function chatValue(raw: Record<string, unknown>, key: keyof ChatSettings, range: { readonly min: number; readonly max: number }): number {
  const value = raw[key];
  return typeof value === 'number' && Number.isInteger(value) && value >= range.min && value <= range.max
    ? value : DEFAULT_CHAT_SETTINGS[key];
}

function normalizeChat(raw: Record<string, unknown>): ChatSettings {
  const pagesBefore = chatValue(raw, 'pagesBefore', CHAT_LIMITS.contextPages);
  const pagesAfter = chatValue(raw, 'pagesAfter', CHAT_LIMITS.contextPages);
  return {
    pagesBefore, pagesAfter,
    imagesBefore: imageRange(raw['imagesBefore'], pagesBefore),
    imagesAfter: imageRange(raw['imagesAfter'], pagesAfter),
    maxScreenshots: chatValue(raw, 'maxScreenshots', CHAT_LIMITS.screenshots),
    maxQuotes: chatValue(raw, 'maxQuotes', CHAT_LIMITS.quotes),
    maxAgentRounds: chatValue(raw, 'maxAgentRounds', CHAT_LIMITS.agentRounds),
  };
}

/** 存储里读出的联网搜索设置：顺序去掉不认识与重复的服务、补上缺的，条数越界时回退默认值，密钥缺失按空处理。 */
function normalizeSearch(value: unknown): SearchSettings {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const keysRaw = raw['keys'] && typeof raw['keys'] === 'object' && !Array.isArray(raw['keys'])
    ? raw['keys'] as Record<string, unknown> : {};
  const keys = { ...DEFAULT_SEARCH_SETTINGS.keys };
  for (const id of SEARCH_PROVIDERS) {
    const key = keysRaw[id];
    if (typeof key === 'string') keys[id] = key.slice(0, 4_000);
  }
  const listed = (Array.isArray(raw['order']) ? raw['order'] : [])
    .filter((id): id is SearchProviderId => (SEARCH_PROVIDERS as readonly unknown[]).includes(id));
  const order = [...new Set([...listed, ...SEARCH_PROVIDERS])];
  const maxResults = raw['maxResults'];
  return {
    enabled: raw['enabled'] === true,
    order,
    maxResults: typeof maxResults === 'number' && Number.isInteger(maxResults)
      && maxResults >= SEARCH_MAX_RESULTS.min && maxResults <= SEARCH_MAX_RESULTS.max
      ? maxResults : DEFAULT_SEARCH_SETTINGS.maxResults,
    keys,
  };
}

/** 校验并修补存储里读出的设置（旧形状/损坏字段回退默认值，不阻塞启动）。 */
export function normalizeSettings(value: unknown): AppSettings {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const theme = typeof raw['theme'] === 'string' && raw['theme'].trim() ? raw['theme'].trim().slice(0, 100) : DEFAULT_THEME;
  const language = (LANGUAGES as readonly string[]).includes(String(raw['language'])) ? raw['language'] as AppLanguage : 'auto';

  // An older installation may have assigned Ctrl/⌘+F before PDF find existed.
  let shortcuts = raw['shortcuts'];
  if (shortcuts && typeof shortcuts === 'object' && !Array.isArray(shortcuts)
    && !Object.hasOwn(shortcuts, 'pdfFind') && Object.values(shortcuts).includes(shortcutDefaults.pdfFind)) {
    shortcuts = { ...shortcuts, pdfFind: '' };
  }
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
  const chatRaw = raw['chat'] && typeof raw['chat'] === 'object' ? raw['chat'] as Record<string, unknown> : {};
  const readingRaw = raw['reading'] && typeof raw['reading'] === 'object' ? raw['reading'] as Record<string, unknown> : {};
  const depth = readingRaw['markdownHeadingDepth'];
  return {
    theme,
    language,
    hoverHints: raw['hoverHints'] !== false,
    uiFontSize: isUiFontSize(raw['uiFontSize']) ? raw['uiFontSize'] : UI_FONT_SIZE.default,
    shortcuts: validOverrides(shortcuts, shortcutDefaults, mac) ? shortcuts : {},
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
    chat: normalizeChat(chatRaw),
    reading: {
      showExplanation: readingRaw['showExplanation'] !== false,
      showChat: readingRaw['showChat'] !== false,
      markdownHeadingDepth: typeof depth === 'number' && Number.isInteger(depth) && depth >= MARKDOWN_HEADING_DEPTH.min
        && depth <= MARKDOWN_HEADING_DEPTH.max ? depth : DEFAULT_READING_SETTINGS.markdownHeadingDepth,
      restoreLastSession: readingRaw['restoreLastSession'] === true,
      themedDocuments: readingRaw['themedDocuments'] === true,
      filterFormula: readingRaw['filterFormula'] !== false,
    },
    search: normalizeSearch(raw['search']),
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
    hoverHints: patch.hoverHints ?? current.hoverHints,
    uiFontSize: patch.uiFontSize ?? current.uiFontSize,
    // Replace the full override set atomically: removing a key restores its platform default.
    shortcuts: patch.shortcuts ?? current.shortcuts,
    models,
    features,
    capabilities: { ...current.capabilities, ...(patch.capabilities ?? {}) },
    chat: normalizeChat({ ...current.chat, ...(patch.chat ?? {}) }),
    reading: { ...current.reading, ...(patch.reading ?? {}) },
    search: {
      ...current.search,
      ...(patch.search ?? {}),
      keys: { ...current.search.keys, ...(patch.search?.keys ?? {}) },
    },
  };
}

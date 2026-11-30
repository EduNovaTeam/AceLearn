/**
 * 应用设置：单行 JSON 存储（单用户本地应用），模型配置是一组行（默认行固定 models[0]），
 * 每个功能按 id 引用一行。GET 返回完整设置（含 API Key，本地界面自己遮罩）。
 * 启动时可用 DECKRUSH_MODEL_* 环境变量为默认行「尚未配置接口地址」的实例播种。
 */
import {
  DEFAULT_CONTEXT_WINDOW_TOKENS,
  DEFAULT_MODEL_ID,
  DEFAULT_SETTINGS,
  mergeSettings,
  normalizeSettings,
  parseSettingsPatch,
  type AppSettings,
  type ModelConfig,
  type ModelFeature,
  type ReasoningEffort,
} from '@/lib/settings';
import type { Db } from './db';

export interface ResolvedModel {
  feature: ModelFeature;
  configId: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  modelId: string;
  contextWindowTokens: number;
  reasoningEffort: ReasoningEffort;
  imageInput: boolean;
  toolCalls: boolean;
}

export class ModelNotConfiguredError extends Error {
  constructor() {
    super('尚未配置模型，请在「设置 → 模型」中填写接口地址、API Key 和模型。');
  }
}

export class SettingsStore {
  constructor(private readonly db: Db) {}

  get(): AppSettings {
    const row = this.db.get<{ json: string }>('SELECT json FROM app_settings WHERE id = 1');
    if (!row) return normalizeSettings(DEFAULT_SETTINGS);
    try {
      return normalizeSettings(JSON.parse(row.json));
    } catch {
      return normalizeSettings(DEFAULT_SETTINGS);
    }
  }

  private save(settings: AppSettings): void {
    this.db.run(
      'INSERT INTO app_settings (id, json, updated_at) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at',
      [JSON.stringify(settings), Date.now()],
    );
  }

  patch(value: unknown): AppSettings {
    const next = mergeSettings(this.get(), parseSettingsPatch(value));
    this.save(next);
    return next;
  }

  /** 仅当默认行还没有接口地址时用环境变量补齐；不会覆盖用户已填的值，也不碰其它行。 */
  seedFromEnvironment(env: NodeJS.ProcessEnv = process.env): void {
    const current = this.get();
    const first = current.models[0];
    if (!first || first.baseUrl) return;
    const baseUrl = (env['DECKRUSH_MODEL_BASE_URL'] ?? '').trim();
    const model = (env['DECKRUSH_MODEL_ID'] ?? '').trim();
    const apiKey = (env['DECKRUSH_MODEL_API_KEY'] ?? '').trim();
    if (!baseUrl && !model && !apiKey) return;
    const models = current.models.map((row, index): ModelConfig => index === 0
      ? {
        ...row,
        ...(baseUrl ? { baseUrl } : {}),
        ...(model ? { model } : {}),
        ...(apiKey ? { apiKey } : {}),
      }
      : row);
    this.save({ ...current, models });
  }

  /**
   * 某功能使用的模型行：选中的行可用（有接口地址与模型 id）时用它，否则回退默认行；
   * 只有默认行也没有接口地址或模型 id 时才返回 null（尚未配置）。
   */
  resolve(feature: ModelFeature): ResolvedModel | null {
    const settings = this.get();
    const usable = (row: ModelConfig | undefined): row is ModelConfig => Boolean(row && row.baseUrl.trim() && row.model.trim());
    const selected = settings.models.find(model => model.id === settings.features[feature]);
    const fallback = settings.models.find(model => model.id === DEFAULT_MODEL_ID) ?? settings.models[0];
    const row = usable(selected) ? selected : usable(fallback) ? fallback : null;
    if (!row) return null;
    return {
      feature,
      configId: row.id || DEFAULT_MODEL_ID,
      name: row.name,
      baseUrl: row.baseUrl,
      apiKey: row.apiKey,
      modelId: row.model,
      contextWindowTokens: row.contextWindowTokens || DEFAULT_CONTEXT_WINDOW_TOKENS,
      reasoningEffort: row.reasoningEffort,
      imageInput: row.imageInput,
      toolCalls: row.toolCalls,
    };
  }
}

export function createSettingsStore(db: Db): SettingsStore {
  return new SettingsStore(db);
}

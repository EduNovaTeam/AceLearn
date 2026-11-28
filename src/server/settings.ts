/**
 * 应用设置：单行 JSON 存储（单用户本地应用），模型 API Key 只保存在服务端，
 * 任何响应都只暴露 apiKeySet。启动时可用 DECKRUSH_MODEL_* 环境变量为「尚未配置接口地址」
 * 的实例播种模型参数（e2e / 开发便捷）。
 */
import {
  DEFAULT_SETTINGS,
  normalizeSettings,
  parseSettingsPatch,
  publicSettings,
  mergeSettings,
  type AppSettings,
  type ModelFeature,
  type PublicAppSettings,
} from '@/lib/settings';
import type { Db } from './db';

export interface ResolvedModel {
  feature: ModelFeature;
  baseUrl: string;
  apiKey: string;
  modelId: string;
  contextWindowTokens: number;
  reasoningEffort: AppSettings['model']['reasoningEffort'];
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

  public(): PublicAppSettings {
    return publicSettings(this.get());
  }

  /** 仅当存储里还没有接口地址时用环境变量补齐（不会覆盖用户在界面上填过的值）。 */
  seedFromEnvironment(env: NodeJS.ProcessEnv = process.env): void {
    const current = this.get();
    if (current.model.baseUrl) return;
    const baseUrl = (env['DECKRUSH_MODEL_BASE_URL'] ?? '').trim();
    const model = (env['DECKRUSH_MODEL_ID'] ?? '').trim();
    const apiKey = (env['DECKRUSH_MODEL_API_KEY'] ?? '').trim();
    if (!baseUrl && !model && !apiKey) return;
    const next = mergeSettings(current, {
      model: {
        ...(baseUrl ? { baseUrl } : {}),
        ...(model ? { model } : {}),
        ...(apiKey ? { apiKey } : {}),
      },
    });
    this.save(next);
  }

  /** 按功能取实际模型 id：功能留空回退默认模型；任一为空返回 null（未配置）。 */
  resolve(feature: ModelFeature): ResolvedModel | null {
    const settings = this.get();
    const modelId = settings.model.features[feature] || settings.model.model;
    if (!settings.model.baseUrl.trim() || !modelId.trim()) return null;
    return {
      feature,
      baseUrl: settings.model.baseUrl,
      apiKey: settings.model.apiKey,
      modelId,
      contextWindowTokens: settings.model.contextWindowTokens,
      reasoningEffort: settings.model.reasoningEffort,
    };
  }
}

export function createSettingsStore(db: Db): SettingsStore {
  return new SettingsStore(db);
}

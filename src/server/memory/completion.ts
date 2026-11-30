/** 记忆两阶段模型调用：按设置里的功能模型行解析；未配置时安静地跳过作业。 */
import type { ModelMessage } from 'ai';
import { completeText } from '@/server/ai/complete';
import type { SettingsStore } from '@/server/settings';

export interface MemoryCompletionPrompt {
  system: string;
  messages: ModelMessage[];
  maxOutputTokens: number;
  json?: boolean;
}

export interface MemoryCompletionResult { text: string; finishReason: string }

export type MemoryCompletion = (
  feature: 'memoryExtract' | 'memoryConsolidate',
  prompt: MemoryCompletionPrompt,
) => Promise<MemoryCompletionResult>;

export class MemoryModelUnavailableError extends Error {
  constructor(feature: 'memoryExtract' | 'memoryConsolidate') {
    super(`尚未配置用于${feature === 'memoryExtract' ? '记忆提取' : '记忆整理'}的模型。`);
  }
}

export function createMemoryCompletion(settings: SettingsStore): MemoryCompletion {
  return async (feature, prompt) => {
    const model = settings.resolve(feature);
    if (!model) throw new MemoryModelUnavailableError(feature);
    const result = await completeText(model, {
      system: prompt.system,
      messages: prompt.messages,
      maxOutputTokens: prompt.maxOutputTokens,
      temperature: 0,
      json: prompt.json ?? true,
    });
    return { text: result.text, finishReason: result.finishReason };
  };
}

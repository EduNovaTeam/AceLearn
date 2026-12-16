/** 记忆两阶段模型调用：按设置里的功能模型行解析；未配置时安静地跳过作业。 */
import type { ModelMessage } from 'ai';
import { modelConfiguration } from '@/lib/ai/provider';
import { completeText } from '@/server/ai/complete';
import type { SettingsStore } from '@/server/settings';

export interface MemoryCompletionPrompt {
  system: string;
  messages: ModelMessage[];
  maxOutputTokens: number;
  json?: boolean;
  abortSignal?: AbortSignal;
}

export interface MemoryCompletionResult { text: string; finishReason: string }

type MemoryFeature = 'memoryExtract' | 'memoryConsolidate';

export type MemoryCompletion = (
  feature: MemoryFeature,
  prompt: MemoryCompletionPrompt,
) => Promise<MemoryCompletionResult>;

export class MemoryModelUnavailableError extends Error {
  constructor(feature: MemoryFeature) {
    super(`尚未配置用于${feature === 'memoryExtract' ? '记忆提取' : '记忆整理'}的模型。`);
  }
}

export interface MemoryExecution {
  completion: MemoryCompletion;
  signal?: AbortSignal;
  enabled?: () => boolean;
}

export function memoryPaused(execution: MemoryExecution): boolean {
  return Boolean(execution.signal?.aborted) || execution.enabled?.() === false;
}

/** SDK 和传输层均收到取消信号；即便上游不响应取消，也不能继续续租或阻塞退出。 */
export async function runMemoryCompletion(
  execution: MemoryExecution, feature: MemoryFeature, prompt: MemoryCompletionPrompt,
): Promise<MemoryCompletionResult> {
  if (memoryPaused(execution)) throw new MemoryModelUnavailableError(feature);
  const deadline = new AbortController();
  const signal = execution.signal ? AbortSignal.any([execution.signal, deadline.signal]) : deadline.signal;
  const timeout = setTimeout(() => deadline.abort(new Error('Memory model request timed out.')), modelConfiguration().timeoutMs);
  timeout.unref();
  const stopped = Promise.withResolvers<never>();
  const abort = () => stopped.reject(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  try {
    const result = await Promise.race([execution.completion(feature, { ...prompt, abortSignal: signal }), stopped.promise]);
    signal.throwIfAborted();
    if (memoryPaused(execution)) throw new MemoryModelUnavailableError(feature);
    if (result.finishReason !== 'stop') throw new Error(`Incomplete memory response (finish_reason=${result.finishReason}).`);
    return result;
  } finally {
    signal.removeEventListener('abort', abort);
    clearTimeout(timeout);
  }
}

export function createMemoryCompletion(settings: SettingsStore): MemoryCompletion {
  return async (feature, prompt) => {
    prompt.abortSignal?.throwIfAborted();
    if (!settings.get().capabilities.memory) throw new MemoryModelUnavailableError(feature);
    const model = settings.resolve(feature);
    if (!model) throw new MemoryModelUnavailableError(feature);
    const result = await completeText(model, {
      system: prompt.system,
      messages: prompt.messages,
      maxOutputTokens: prompt.maxOutputTokens,
      temperature: 0,
      json: prompt.json ?? true,
      abortSignal: prompt.abortSignal,
    });
    return { text: result.text, finishReason: result.finishReason };
  };
}

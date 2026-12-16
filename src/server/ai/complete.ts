/** 一次性文本调用（上下文压缩）：同一 OpenAI 兼容连接，收齐正文与 provider 用量后返回。 */
import { Output, streamText, type ModelMessage } from 'ai';
import { ChatContextCompactionError, type CompactionPrompt, type CompactionRunner } from '@/server/chat/compaction';
import type { ResolvedModel } from '@/server/settings';
import { createLanguageModel, modelRequestOptions } from './model';

export interface CompletionUsage { inputTokens: number; outputTokens: number; totalTokens: number }
export interface CompletionResult {
  text: string;
  /** provider 未回报用量时为 null。 */
  usage: CompletionUsage | null;
  finishReason: string;
  modelName: string;
}
export interface CompletionOptions {
  system?: string;
  messages: ModelMessage[];
  maxOutputTokens: number;
  temperature?: number;
  abortSignal?: AbortSignal;
  /** 要求 JSON 对象输出（OpenAI 兼容 response_format=json_object）。 */
  json?: boolean;
}

export async function completeText(model: ResolvedModel, options: CompletionOptions): Promise<CompletionResult> {
  const result = streamText({
    model: createLanguageModel(model),
    maxRetries: 0,
    ...(options.system ? { system: options.system } : {}),
    messages: options.messages,
    maxOutputTokens: options.maxOutputTokens,
    ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
    ...(options.json ? { output: Output.json() } : {}),
    ...(options.abortSignal ? { abortSignal: options.abortSignal } : {}),
    ...modelRequestOptions(model),
  });
  const [text, usage, finishReason] = await Promise.all([result.text, result.totalUsage, result.finishReason]);
  const input = usage?.inputTokens ?? 0, output = usage?.outputTokens ?? 0;
  const total = usage?.totalTokens ?? input + output;
  return {
    text,
    usage: total > 0 ? { inputTokens: input, outputTokens: output, totalTokens: total } : null,
    finishReason: String(finishReason),
    modelName: model.modelId,
  };
}

/** 每批压缩沿用本轮的取消与超时信号，不重新开始计时。 */
export function createCompactionRunner(resolve: () => ResolvedModel | null, signal?: AbortSignal): CompactionRunner {
  return async (prompt: CompactionPrompt) => {
    signal?.throwIfAborted();
    const model = resolve();
    if (!model) throw new ChatContextCompactionError('尚未配置用于上下文压缩的模型。');
    let result: CompletionResult;
    try {
      result = await completeText(model, {
        system: prompt.system,
        messages: prompt.messages,
        maxOutputTokens: prompt.maxTokens,
        temperature: 0.1,
        abortSignal: signal,
      });
    } catch (cause) {
      signal?.throwIfAborted();
      throw new ChatContextCompactionError(`上下文压缩模型调用失败：${cause instanceof Error ? cause.message : String(cause)}`);
    }
    signal?.throwIfAborted();
    return { text: result.text, finishReason: result.finishReason, reportedInputTokens: result.usage?.inputTokens ?? 0 };
  };
}

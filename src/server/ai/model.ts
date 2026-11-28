/** OpenAI 兼容模型运行期：一个连接、默认模型 id、按功能取模型、思考档位与 DeepSeek thinking 开关。 */
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModel } from 'ai';
import type { ResolvedModel } from '@/server/settings';

const PROVIDER_NAME = 'deckrush';

/** 用户可能粘贴 LiteLLM 风格的 provider 前缀；直连 OpenAI 兼容端点时剥离。 */
const PROVIDER_PREFIXES = new Set([
  'openai', 'deepseek', 'anthropic', 'gemini', 'google', 'moonshot', 'zhipu', 'siliconflow',
  'azure', 'groq', 'mistral', 'xai', 'openrouter', 'qwen', 'ollama',
]);

export function transportModelId(modelId: string): string {
  const slash = modelId.indexOf('/');
  if (slash < 0) return modelId;
  const prefix = modelId.slice(0, slash).toLowerCase();
  return PROVIDER_PREFIXES.has(prefix) ? modelId.slice(slash + 1) : modelId;
}

function usesDeepSeekThinking(modelId: string): boolean {
  return modelId.startsWith('deepseek/') || modelId.includes('deepseek-');
}

export function createLanguageModel(model: ResolvedModel): LanguageModel {
  const enabled = model.reasoningEffort !== 'none';
  const deepseek = usesDeepSeekThinking(model.modelId);
  const provider = createOpenAICompatible({
    name: PROVIDER_NAME,
    baseURL: model.baseUrl,
    apiKey: model.apiKey || undefined,
    // 流式响应末尾附带 provider 实测用量（用于校准上下文估算）。
    includeUsage: true,
    // DeepSeek 的 thinking 开关不是 OpenAI 标准字段，只能合并进请求体；
    // 其它 OpenAI 兼容服务不认识该字段，直接下发会被打 400。
    transformRequestBody: body => deepseek
      ? { ...body, thinking: { type: enabled ? 'enabled' : 'disabled' } }
      : body,
  });
  return provider.chatModel(transportModelId(model.modelId));
}

/** 思考档位：'none' = 关闭（不下发 reasoning_effort），其余原样下发。 */
export function modelRequestOptions(model: ResolvedModel) {
  return model.reasoningEffort === 'none'
    ? {}
    : { providerOptions: { openaiCompatible: { reasoningEffort: model.reasoningEffort } } };
}

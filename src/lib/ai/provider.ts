export interface ModelBudget { contextTokens: number; outputTokens: number; imageTokens: number; maxImages: number }

function integer(name: string, fallback: number, minimum: number, maximum: number) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) throw new Error(`服务端 ${name} 配置无效。`);
  return value;
}

/** 讲解/问答的输出与图片预算；上下文窗口由设置里的「上下文窗口」决定。 */
export function modelConfiguration(): Omit<ModelBudget, 'contextTokens'> & { timeoutMs: number; explainOutputTokens: number } {
  const outputTokens = integer('MODEL_OUTPUT_TOKENS', 4096, 128, 64000);
  return {
    outputTokens,
    explainOutputTokens: integer('MODEL_EXPLAIN_OUTPUT_TOKENS', Math.min(64000, outputTokens + 12288), 128, 64000),
    imageTokens: integer('MODEL_IMAGE_TOKENS', 4096, 256, 100000),
    maxImages: integer('MODEL_MAX_IMAGES', 4, 1, 4),
    timeoutMs: integer('MODEL_TIMEOUT_MS', 120000, 1000, 600000),
  };
}

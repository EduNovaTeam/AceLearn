/**
 * 一次回答的上下文占用预算（界面上「最后一次输出」下方的圆环）。
 *
 * 不是累计用量：usedTokens = 最后（当前有效）一次模型请求的输入 + 输出。
 * 工具多步与续写都以最后一次请求为准，不把各次请求相加；provider 没有回报
 * 用量时，用与本轮压缩相同的 token 估计器估算，并标 estimated。
 */
import { estimateMessages, estimateText, type EstimableMessage } from './tokens';

/** AI SDK data part 的稳定 id：同一条回答里反复更新同一个 part。 */
export const CONTEXT_BUDGET_PART_ID = 'context-budget';

export interface ContextBudget {
  /** 最后一次模型请求的 input + output（不是累计）。 */
  usedTokens: number;
  /** 本轮功能模型配置的上下文窗口。 */
  contextWindow: number;
  /** true = provider 未回报用量，数字由 token 估计器给出。 */
  estimated: boolean;
}

/** provider 回报的用量（AI SDK LanguageModelUsage 的子集）。 */
export interface ContextBudgetUsage {
  inputTokens?: number | null;
  outputTokens?: number | null;
  totalTokens?: number | null;
  raw?: Record<string, unknown>;
}

/** 只写 data part；createUIMessageStream 的 writer 直接满足。 */
export interface ContextBudgetWriter {
  write(part: { type: 'data-context-budget'; id: string; data: ContextBudget }): void;
}

function tokenCount(value: unknown, min: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min) return undefined;
  return Math.round(value);
}

function budget(usedTokens: unknown, contextWindow: unknown, estimated: boolean): ContextBudget | undefined {
  const used = tokenCount(usedTokens, 1);
  const window = tokenCount(contextWindow, 1);
  if (used === undefined || window === undefined) return undefined;
  return { usedTokens: used, contextWindow: window, estimated };
}

/** 将要发给模型的提示词（system + messages）的估算，和本轮压缩用同一套估计器。 */
export function promptTokenEstimate(system: string, messages: readonly EstimableMessage[]): number {
  return estimateMessages([{ role: 'system', content: system }, ...messages]);
}

/** 尚未发出模型请求时的初值：只有提示词占用，必然 estimated。 */
export function estimatedPromptBudget(promptTokens: unknown, contextWindow: unknown): ContextBudget | undefined {
  return budget(tokenCount(promptTokens, 1), contextWindow, true);
}

// The OpenAI-compatible adapter substitutes zero for missing fields, and the SDK then
// synthesizes a total. Only the original provider object distinguishes omitted from zero.
function counts(usage: ContextBudgetUsage | undefined) {
  const raw = usage?.raw;
  return {
    input: tokenCount(raw ? raw.prompt_tokens : usage?.inputTokens, 1),
    output: tokenCount(raw ? raw.completion_tokens : usage?.outputTokens, 0),
    total: tokenCount(raw ? raw.total_tokens : usage?.totalTokens, 1),
  };
}

function wirePrompt(requestBody: unknown) {
  let body = requestBody;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { return undefined; }
  }
  if (!body || typeof body !== 'object' || !('messages' in body) || !Array.isArray(body.messages)) return undefined;
  const messages = body.messages.map((message: EstimableMessage & { tool_calls?: unknown; reasoning_content?: string }) => {
    const { tool_calls: calls, reasoning_content: reasoning } = message;
    if (!calls && !reasoning) return message;
    const content = Array.isArray(message.content) ? [...message.content] : [{ type: 'text', text: message.content ?? '' }];
    if (reasoning) content.push({ type: 'reasoning', text: reasoning });
    if (calls) content.push({ type: 'tool-calls', calls });
    return { role: message.role, content };
  });
  const tools = 'tools' in body && Array.isArray(body.tools) && body.tools.length ? body.tools : undefined;
  return { messages, tools };
}

/** Calibration is meaningful only for one measured step paired with its own wire request. */
export function promptSample(usage: ContextBudgetUsage, requestBody: unknown) {
  const promptTokens = counts(usage).input;
  if (!promptTokens) return undefined;
  const prompt = wirePrompt(requestBody);
  if (!prompt) return undefined;
  if (prompt.tools) prompt.messages.push({ role: 'tools', content: JSON.stringify(prompt.tools) });
  return { promptMessages: prompt.messages, promptTokens };
}

/** 这一步是否由 provider 完整回报了用量（input+output 或 total）；是则不需要再估算提示词。 */
export function measuredContextBudget(
  usage: ContextBudgetUsage | undefined,
  contextWindow: number,
): ContextBudget | undefined {
  const { input, output, total } = counts(usage);
  if (input !== undefined && output !== undefined) return budget(input + output, contextWindow, false);
  return total !== undefined ? budget(total, contextWindow, false) : undefined;
}

/**
 * 一步完成后的预算：provider 实测优先；缺实测时用该步实际 prompt 估算 + 输出文本估算，
 * estimated = true。输入未知（没有请求消息也没有先前的 prompt 估算）时返回 undefined。
 */
export function stepContextBudget(
  usage: ContextBudgetUsage | undefined,
  promptTokens: number | undefined,
  outputText: string | readonly unknown[],
  contextWindow: number,
): ContextBudget | undefined {
  const measured = measuredContextBudget(usage, contextWindow);
  if (measured) return measured;
  const { input, output } = counts(usage);
  const prompt = input ?? tokenCount(promptTokens, 1);
  if (prompt === undefined) return undefined;
  const generated = output ?? (typeof outputText === 'string' ? estimateText(outputText)
    : estimateMessages([{ role: 'assistant', content: outputText }]));
  return budget(prompt + generated, contextWindow, true);
}

const key = (budget: ContextBudget) => `${budget.usedTokens}/${budget.contextWindow}/${budget.estimated}`;

export interface ContextBudgetReporter {
  /** execute 拿到 writer 后调用；把此前缓冲的最新预算补发出去。 */
  attach(writer: ContextBudgetWriter): void;
  /** 本轮提示词准备完（压缩后 / 将要发出模型请求）时的初值。 */
  initial(promptTokens: number): void;
  /** 记录即将发出的这一步的提示词估算（provider 缺用量时兜底）。 */
  prompt(system: string, messages: readonly EstimableMessage[]): void;
  /** 一步完成后更新；未知预算不发送。 */
  step(usage: ContextBudgetUsage | undefined, outputText: string | readonly unknown[], requestBody?: unknown): void;
}

/**
 * 收集一步回答的预算并写入流。只发送有效预算（正数、有限），重复值不重复发送；
 * 完成或中断后流里保留最后一次值。
 *
 * provider 回报了用量时不估算提示词：prepareStep 只保留该步 prompt 的引用，只有缺用量时
 * 才做一次整条 prompt 估算（按模型请求/工具配置变化的频率，不按 token）。
 */
export function createContextBudgetReporter(contextWindow: number): ContextBudgetReporter {
  let writer: ContextBudgetWriter | undefined;
  let promptSystem: string | undefined;
  let promptMessages: readonly EstimableMessage[] | undefined;
  let promptTokens: number | undefined;
  let latest: ContextBudget | undefined;
  let latestKey = '';
  const emit = (next: ContextBudget | undefined) => {
    if (!next) return;
    const nextKey = key(next);
    if (nextKey === latestKey) return;
    latest = next;
    latestKey = nextKey;
    writer?.write({ type: 'data-context-budget', id: CONTEXT_BUDGET_PART_ID, data: next });
  };
  const promptEstimate = () => {
    if (promptTokens === undefined && promptMessages) promptTokens = promptTokenEstimate(promptSystem ?? '', promptMessages);
    return promptTokens;
  };
  return {
    attach(next) {
      writer = next;
      if (latest) writer.write({ type: 'data-context-budget', id: CONTEXT_BUDGET_PART_ID, data: latest });
    },
    initial(tokens) {
      promptTokens = tokenCount(tokens, 1);
      emit(estimatedPromptBudget(promptTokens, contextWindow));
    },
    prompt(system, messages) {
      promptSystem = system;
      promptMessages = messages;
      promptTokens = undefined;
    },
    step(usage, outputText, requestBody) {
      const measured = measuredContextBudget(usage, contextWindow);
      if (measured) {
        emit(measured);
        return;
      }
      const { input } = counts(usage);
      const prompt = input === undefined ? wirePrompt(requestBody) : undefined;
      const tokens = prompt ? estimateMessages(prompt.messages) + (prompt.tools ? estimateText(JSON.stringify(prompt.tools)) : 0)
        : input ?? promptEstimate();
      emit(stepContextBudget(usage, tokens, outputText, contextWindow));
    },
  };
}

import { describe, expect, it } from 'vitest';
import { createContextBudgetReporter, promptSample, stepContextBudget, type ContextBudget } from '@/server/chat/budget';
import { estimateMessages, estimateText } from '@/server/chat/tokens';

describe('context occupancy estimation', () => {
  it('includes wire tool schemas, prior tool calls, reasoning and generated tool arguments when usage is absent', () => {
    const seen: ContextBudget[] = [];
    const reporter = createContextBudgetReporter(131072);
    reporter.attach({ write: part => { seen.push(part.data); } });
    reporter.initial(100);
    reporter.prompt('system', [{ role: 'user', content: 'question' }]);
    const tools = [{ type: 'function', function: { name: 'read_pages', parameters: { type: 'object', properties: { pages: { type: 'array' } } } } }];
    const calls = [{ id: 'c', type: 'function', function: { name: 'read_pages', arguments: '{"pages":[1]}' } }];
    const messages = [{ role: 'system', content: 'rules' }, { role: 'assistant', content: '', reasoning_content: 'prior reasoning', tool_calls: calls }];
    const output = [{ type: 'reasoning', text: 'thinking through the formula' }, { type: 'tool-call', toolName: 'read_pages', input: { pages: [1] } }];
    reporter.step(undefined, output, JSON.stringify({ messages, tools }));
    const prompt = estimateMessages([messages[0], { role: 'assistant', content: [
      { type: 'text', text: '' }, { type: 'reasoning', text: 'prior reasoning' }, { type: 'tool-calls', calls },
    ] }])
      + estimateText(JSON.stringify(tools));
    expect(seen.at(-1)).toEqual({ usedTokens: prompt + estimateMessages([{ role: 'assistant', content: output }]), contextWindow: 131072, estimated: true });
  });

  it('does not mistake adapter zeroes and derived totals for measurements', () => {
    const inputOnly = { inputTokens: 100, outputTokens: 0, totalTokens: 100, raw: { prompt_tokens: 100 } };
    const outputOnly = { inputTokens: 0, outputTokens: 12, totalTokens: 12, raw: { completion_tokens: 12 } };
    expect(stepContextBudget(inputOnly, 200, 'answer', 8192)).toMatchObject({ usedTokens: 102, estimated: true });
    expect(stepContextBudget(outputOnly, 200, 'answer', 8192)).toMatchObject({ usedTokens: 212, estimated: true });
    expect(stepContextBudget({ ...inputOnly, raw: { prompt_tokens: 100, completion_tokens: 0 } }, 200, '', 8192))
      .toMatchObject({ usedTokens: 100, estimated: false });
    expect(stepContextBudget({ raw: { total_tokens: 97 } }, 200, '', 8192)).toMatchObject({ usedTokens: 97, estimated: false });
    expect(promptSample(outputOnly, { messages: [] })).toBeUndefined();
    expect(promptSample(inputOnly, undefined)).toBeUndefined();
  });

  it('does not inspect large request metadata when complete provider usage is available', () => {
    const seen: ContextBudget[] = [];
    const reporter = createContextBudgetReporter(8192);
    reporter.attach({ write: part => { seen.push(part.data); } });
    const request = { get messages() { throw new Error('should not estimate'); } };
    reporter.step({ inputTokens: 60, outputTokens: 20 }, 'answer', request);
    expect(seen).toEqual([{ usedTokens: 80, contextWindow: 8192, estimated: false }]);
  });
});

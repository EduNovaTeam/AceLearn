import { describe, expect, it } from 'vitest';
import { createContextBudgetReporter, type ContextBudget } from '@/server/chat/budget';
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
    const messages = [{ role: 'system', content: 'rules' }, { role: 'assistant', content: '', tool_calls: calls }];
    const output = [{ type: 'reasoning', text: 'thinking through the formula' }, { type: 'tool-call', toolName: 'read_pages', input: { pages: [1] } }];
    reporter.step(undefined, output, JSON.stringify({ messages, tools }));
    const prompt = estimateMessages([messages[0], { role: 'assistant', content: [{ type: 'text', text: '' }, { type: 'tool-calls', calls }] }])
      + estimateText(JSON.stringify(tools));
    expect(seen.at(-1)).toEqual({ usedTokens: prompt + estimateMessages([{ role: 'assistant', content: output }]), contextWindow: 131072, estimated: true });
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

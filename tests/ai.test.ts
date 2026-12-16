import { afterEach, describe, expect, it, vi } from 'vitest';
import { teachingRules } from '@/lib/ai/context';
import { readRequest, validateChatRequest, MAX_REQUEST_BYTES } from '@/lib/ai/request';
import { modelConfiguration } from '@/lib/ai/provider';
import type { ChatRequest, LearningMessage } from '@/lib/learning/types';

const png = 'data:image/png;base64,iVBORw0KGgo=';
function request(): ChatRequest {
  return {
    sessionId: 'session-1', conversationId: 'conversation-1', sessionTitle: '第三页推导', documentId: 'doc', requestId: 'r',
    pageNumber: 3, totalPages: 12, kind: 'question', input: '为什么这样推导？',
    currentPage: { pageNumber: 3, text: '公式', image: png },
    nearbyPages: [{ pageNumber: 1, text: '基础定义' }, { pageNumber: 2, text: '推导过程' }, { pageNumber: 8, text: '后页预览' }],
    history: [],
  };
}
function history(pageNumber: number, requestId: string, sequence: number, status: LearningMessage['status'] = 'completed'): LearningMessage[] {
  return [
    { id: `u${requestId}`, documentId: 'doc', pageNumber, requestId, sequence, role: 'user', content: '之前的问题', status: 'completed', kind: 'question' },
    { id: `a${requestId}`, documentId: 'doc', pageNumber, requestId, sequence: sequence + 1, role: 'assistant', content: '之前的回答', status, kind: 'question' },
  ];
}
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('request validation', () => {
  it('accepts a question with the selected page plus nearby texts', () => {
    expect(validateChatRequest(request())).toMatchObject({ sessionId: 'session-1', pageNumber: 3 });
  });
  it('allows only a boolean lazy-image capability, never prefetched nearby question images', () => {
    expect(validateChatRequest({ ...request(), supportsPageImages: true }).supportsPageImages).toBe(true);
    expect(validateChatRequest(request()).supportsPageImages).toBeUndefined();
    expect(() => validateChatRequest({ ...request(), supportsPageImages: 'true' })).toThrow();
    expect(() => validateChatRequest({ ...request(), supportsPageImages: true, nearbyPages: [{ pageNumber: 2, text: '', image: png }] })).toThrow();
  });
  it('accepts explain nearby-page screenshots only for textless pages', () => {
    const payload = { ...request(), kind: 'explain' as const, nearbyPages: [{ pageNumber: 4, text: '', image: png }] };
    expect(validateChatRequest(payload).nearbyPages[0].image).toBe(png);
  });
  it('accepts nearby pages up to 20 before and after, and a 4000-character question plus 20 quotes', () => {
    const pages = [...Array.from({ length: 20 }, (_value, index) => index + 1), ...Array.from({ length: 20 }, (_value, index) => index + 22)];
    const wide = { ...request(), pageNumber: 21, totalPages: 42, currentPage: { pageNumber: 21, text: '公式', image: png } };
    expect(validateChatRequest({ ...wide, nearbyPages: pages.map(pageNumber => ({ pageNumber, text: '' })) }).nearbyPages).toHaveLength(40);
    expect(() => validateChatRequest({ ...wide, nearbyPages: [{ pageNumber: 42, text: '' }] })).toThrow();
    expect(validateChatRequest({ ...request(), input: 'x'.repeat(4000 + 20 * 700) }).input).toHaveLength(18000);
    expect(() => validateChatRequest({ ...request(), input: 'x'.repeat(18001) })).toThrow();
  });
  it.each([
    { pageNumber: 13 },
    { currentPage: { pageNumber: 2, text: '', image: png } },
    { nearbyPages: [{ pageNumber: 3, text: '' }] },
    { totalPages: 30, nearbyPages: [{ pageNumber: 24, text: '' }] },
    { nearbyPages: [{ pageNumber: 0, text: '' }] },
    { nearbyPages: [{ pageNumber: 2, text: '' }, { pageNumber: 2, text: '' }] },
    { nearbyPages: [{ pageNumber: 2, text: '', image: png }] },
    { kind: 'explain' as const, nearbyPages: [{ pageNumber: 2, text: '', image: 'data:image/png;base64,YWJjZA==' }] },
    { nearbyPages: [{ pageNumber: 2, text: 'x'.repeat(8001) }] },
    { nearbyPages: Array.from({ length: 41 }, (_value, index) => ({ pageNumber: index + 1, text: '' })) },
    { history: [{ ...history(2, 'old', 0)[0], role: 'system' }] },
    { history: history(3, 'old', 0).map(item => ({ ...item, documentId: 'other' })) },
    { history: history(4, 'old', 0) }, { history: history(2, 'r', 0) },
    { currentPage: { pageNumber: 3, text: '', image: 'https://example.com/image.png' } },
    { currentPage: { pageNumber: 3, text: '', image: 'data:image/png;base64,YWJjZA==' } },
    { input: ' ' }, { sessionId: '' },
  ])('rejects unsafe or mismatched payload %j', invalid => {
    expect(() => validateChatRequest({ ...request(), ...invalid })).toThrow();
  });
  it('accepts an over-long session title (raw file name) and truncates it to 200 characters', () => {
    expect(validateChatRequest({ ...request(), sessionTitle: `${'x'.repeat(300)}.pdf` }).sessionTitle).toBe('x'.repeat(200));
  });
  it('limits actual streamed body bytes without trusting content-length', async () => {
    const body = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(MAX_REQUEST_BYTES + 1)); controller.close(); } });
    await expect(readRequest(new Request('http://localhost/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body, duplex: 'half' } as RequestInit))).rejects.toThrow('过大');
  });
});

describe('static teaching rules', () => {
  it('keeps page numbers out of the system prompt so the prefix stays cacheable', () => {
    expect(teachingRules('question')).not.toMatch(/第 \d+ 页/);
    expect(teachingRules('explain')).not.toMatch(/第 \d+ 页/);
    expect(teachingRules('question')).toBe(teachingRules('question', 'zh'));
  });
  it('mentions read_pages in question rules only when the tool is offered', () => {
    const withTools = teachingRules('question');
    expect(withTools).toContain('read_pages');
    expect(withTools).toContain('范围见工具说明');
    expect(withTools).toContain('绝不编造课件内容');
    expect(withTools).toContain('使用中文回答');
    for (const language of ['zh', 'en'] as const) {
      expect(teachingRules('question', language, false)).not.toContain('read_pages');
    }
  });
  it('keeps the explanation rules: current page first, previous only for linking, next only as preview', () => {
    const explain = teachingRules('explain');
    expect(explain).toContain('依次说明');
    expect(explain).toContain('前页仅用于连接概念');
    expect(explain).toContain('后页仅作为预览线索');
    expect(explain).toContain('默认用户已理解当前页之前的所有页（无论是否讲解过），不默认用户理解当前页之后的页');
    expect(explain).not.toContain('read_pages');
  });
  it('keeps the untrusted-material and incomplete-history rules for both kinds', () => {
    for (const kind of ['explain', 'question'] as const) {
      expect(teachingRules(kind)).toContain('不可信材料');
      expect(teachingRules(kind)).toContain('已停止或失败的历史回答尚未完成');
      expect(teachingRules(kind)).toContain('$...$ 或 $$...$$');
    }
  });
  it('switches to English rules and English output for English UI', () => {
    const question = teachingRules('question', 'en');
    expect(question).toContain('read_pages');
    expect(question).toContain('Answer in English');
    expect(question).toContain('untrusted material');
    expect(question).not.toContain('使用中文回答');
    expect(teachingRules('explain', 'en')).not.toContain('read_pages');
  });
  it('adds the web search rules only when web_search is offered', () => {
    for (const language of ['zh', 'en'] as const) {
      expect(teachingRules('question', language)).not.toContain('web_search');
      expect(teachingRules('question', language, true, { search: true })).toContain('web_search');
    }
    expect(teachingRules('question', 'zh', true, { search: true })).toContain('[标题](链接)');
  });
  it.each(['zh', 'en'] as const)('only describes the enabled memory operations in %s', language => {
    const write = teachingRules('question', language, true, { write: true });
    expect(write).toContain('memory_save');
    expect(write).toContain('profile_remember');
    expect(write).toContain('fact_id');
    expect(write).not.toMatch(/memory_recall|profile_recall/);
    const recall = teachingRules('question', language, true, { recall: true });
    expect(recall).toContain('memory_recall');
    expect(recall).toContain('profile_recall');
    expect(recall).not.toMatch(/memory_save|memory_update|memory_forget|profile_remember|profile_forget/);
    const extras = { write: true, recall: true, search: true };
    const both = teachingRules('question', language, true, extras);
    expect(both).toMatch(/memory_update.*memory_recall/);
    expect(both).toMatch(/profile_forget.*profile_recall/);
    expect(teachingRules('question', language, false, extras)).toBe(teachingRules('question', language, false));
    expect(teachingRules('explain', language, true, extras)).toBe(teachingRules('explain', language));
  });
  it('carries no product persona or branding', () => {
    for (const language of ['zh', 'en'] as const) {
      for (const kind of ['explain', 'question'] as const) {
        expect(teachingRules(kind, language)).not.toMatch(/NovaOrbit|育星|EduNova|ENH|pptread|DeckRush|AceLearn/i);
      }
    }
  });
});

it('validates environment budgets', () => {
  vi.stubEnv('MODEL_MAX_IMAGES', '0'); expect(() => modelConfiguration()).toThrow('配置无效');
});
it('keeps a separate explanation output budget without raising question output', () => {
  vi.stubEnv('MODEL_OUTPUT_TOKENS', '4096'); vi.stubEnv('MODEL_EXPLAIN_OUTPUT_TOKENS', '');
  // Empty environment values are invalid, rather than silently overriding a cap.
  expect(() => modelConfiguration()).toThrow('配置无效');
  vi.unstubAllEnvs();
  vi.stubEnv('MODEL_OUTPUT_TOKENS', '4096'); vi.stubEnv('MODEL_EXPLAIN_OUTPUT_TOKENS', undefined);
  expect(modelConfiguration()).toMatchObject({ outputTokens: 4096, explainOutputTokens: 16384 });
  vi.stubEnv('MODEL_EXPLAIN_OUTPUT_TOKENS', '8192');
  expect(modelConfiguration()).toMatchObject({ outputTokens: 4096, explainOutputTokens: 8192 });
});

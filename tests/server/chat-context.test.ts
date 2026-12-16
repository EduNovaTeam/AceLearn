// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { teachingRules } from '@/lib/ai/context';
import type { ChatRequest } from '@/lib/learning/types';
import { ChatContextBudgetError } from '@/server/chat/compaction';
import { prepareChatContext, toModelMessages, type ChatCapabilities, type PrepareChatContextOptions, type PreparedContext } from '@/server/chat/context';
import { appendChatMessage } from '@/server/chat/store';
import { estimateMessages } from '@/server/chat/tokens';
import { createSession, newSessionInput } from '@/server/learning/store';
import { createTestServer, pdfBytes, type TestServer } from './helpers';

let server: TestServer;
beforeEach(() => { server = createTestServer(); });
afterEach(() => {
  vi.unstubAllEnvs();
  server.cleanup();
});

const png = 'data:image/png;base64,iVBORw0KGgo=';
const jpeg = 'data:image/jpeg;base64,/9j/';

function newSession(): { sessionId: string; documentId: string } {
  const id = randomUUID(), documentId = randomUUID();
  createSession(server.db, server.dataDir, newSessionInput({
    id, documentId, title: '课件', fileName: 'lesson.pdf', fileType: 'pdf', totalPages: 12,
  }), { content: pdfBytes() });
  return { sessionId: id, documentId };
}

/** The session's first conversation shares its id. */
function request(sessionId: string, documentId: string, overrides: Partial<ChatRequest> = {}): ChatRequest {
  return {
    sessionId, conversationId: sessionId, documentId, requestId: 'req-current', pageNumber: 8, totalPages: 12,
    kind: 'explain', input: '请讲解本页。',
    currentPage: { pageNumber: 8, text: '当前页文字', image: png },
    nearbyPages: [
      { pageNumber: 3, text: '第 3 页文字' }, { pageNumber: 4, text: '第 4 页文字' },
      { pageNumber: 5, text: '第 5 页文字' }, { pageNumber: 6, text: '第 6 页文字' },
      { pageNumber: 7, text: '第 7 页文字' }, { pageNumber: 9, text: '', image: jpeg },
      { pageNumber: 10, text: '第 10 页文字' }, { pageNumber: 11, text: '第 11 页文字' }, { pageNumber: 12, text: '第 12 页文字' },
    ],
    history: [],
    ...overrides,
  };
}

const capabilities = (overrides: Partial<ChatCapabilities> = {}): ChatCapabilities => ({
  imageInput: true, toolCalls: true, contextCompaction: true, ...overrides,
});

async function prepare(
  payload: ChatRequest, capabilityOverrides: Partial<ChatCapabilities> = {},
  options: Partial<Pick<PrepareChatContextOptions, 'contextWindowTokens' | 'forceCompaction' | 'screenshots' | 'memorySection'>> = {},
): Promise<PreparedContext> {
  const currentUserMessageId = appendChatMessage(server.db, {
    sessionId: payload.sessionId, conversationId: payload.kind === 'question' ? payload.conversationId : null,
    role: 'user', text: payload.input, kind: payload.kind, page: payload.pageNumber, requestId: payload.requestId, status: 'done',
  });
  return prepareChatContext(server.db, {
    db: server.db,
    sessionId: payload.sessionId,
    currentUserMessageId,
    request: payload,
    modelId: payload.kind === 'explain' ? 'explain-model' : 'question-model',
    contextWindowTokens: 131_072,
    language: 'zh',
    capabilities: capabilities(capabilityOverrides),
    compaction: {
      modelName: 'compaction-model',
      contextWindowTokens: 131_072,
      runner: async () => ({ text: '压缩后的检查点', finishReason: 'stop', reportedInputTokens: 0 }),
    },
    ...options,
  });
}

function addTurn(sessionId: string, page: number, userText: string, answerText: string) {
  const requestId = `turn-${randomUUID()}`;
  const common = { sessionId, conversationId: sessionId, kind: 'question' as const, page, requestId, status: 'done' as const };
  const user = appendChatMessage(server.db, { ...common, role: 'user', text: userText });
  const answer = appendChatMessage(server.db, { ...common, role: 'assistant', text: answerText });
  return { user, answer };
}

describe('explain context assembly', () => {
  it('puts static rules first, pages plus input last, with current and textless-nearby images', async () => {
    const { sessionId, documentId } = newSession();
    const payload = request(sessionId, documentId);
    const prepared = await prepare(payload);
    expect(prepared.system).toBe(teachingRules('explain', 'zh'));
    const text = prepared.current.text;
    const markers = ['【课件材料：第 8 页】', '【课件材料：第 3 页】', '【课件材料：第 9 页】', '【课件材料：第 12 页】', payload.input];
    const positions = markers.map(marker => text.indexOf(marker));
    expect(positions.every(index => index >= 0)).toBe(true);
    expect([...positions].sort((left, right) => left - right)).toEqual(positions);
    expect(prepared.current.image).toBe(png);
    expect(prepared.current.extraImages).toEqual([jpeg]);
    expect(text).toContain('【图片 1】');
    expect(text.indexOf('【图片 2】')).toBeGreaterThan(text.indexOf('【课件材料：第 9 页】'));
    expect(text).toContain('本页无可提取文字，请依据页面图片。');

    const { system, messages } = toModelMessages(prepared);
    expect(system).toBe(teachingRules('explain', 'zh'));
    const last = messages[messages.length - 1];
    expect(last.role).toBe('user');
    const parts = last.content as Array<{ type: string; text?: string }>;
    expect(parts[0]).toEqual({ type: 'text', text });
    expect(parts.filter(part => part.type === 'file')).toHaveLength(2);
    expect(prepared.estimatedTokens).toBeLessThanOrEqual(prepared.inputBudget);
  });
});

describe('question context assembly', () => {
  it('sends only the selected page and returns nearby texts as the read_pages library', async () => {
    const { sessionId, documentId } = newSession();
    const payload = request(sessionId, documentId, {
      kind: 'question', input: '这里为什么成立？',
      nearbyPages: [{ pageNumber: 3, text: '临近三' }, { pageNumber: 9, text: '临近九' }],
    });
    const prepared = await prepare(payload);
    expect(prepared.current.text).toContain('【课件材料：第 8 页】');
    expect(prepared.current.text).not.toContain('临近三');
    expect(prepared.current.text).not.toContain('临近九');
    expect(prepared.current.image).toBe(png);
    expect(prepared.current.extraImages).toEqual([]);
    expect([...prepared.pageLibrary]).toEqual([[3, '临近三'], [9, '临近九']]);
  });

  it('inlines nearby page text when tool calls are disabled', async () => {
    const { sessionId, documentId } = newSession();
    const payload = request(sessionId, documentId, {
      kind: 'question', input: '这里为什么成立？',
      nearbyPages: [{ pageNumber: 3, text: '临近三' }, { pageNumber: 9, text: '临近九' }],
    });
    const prepared = await prepare(payload, { toolCalls: false });
    expect(prepared.current.text).toContain('【课件材料：第 3 页】');
    expect(prepared.current.text).toContain('临近三');
    expect(prepared.current.text).toContain('临近九');
    expect(prepared.current.text.indexOf('临近九')).toBeLessThan(prepared.current.text.indexOf(payload.input));
  });

  it.each([true, false])('fits the closest text into the actual window with compaction=%s', async contextCompaction => {
    const { sessionId, documentId } = newSession();
    addTurn(sessionId, 8, '为什么？', '已有完整回答');
    const payload = request(sessionId, documentId, {
      kind: 'question', input: '结合前页解释',
      nearbyPages: [{ pageNumber: 5, text: '更远一页' }, { pageNumber: 7, text: '𐐀'.repeat(3000) }],
    });
    const prepared = await prepare(payload, { contextCompaction, imageInput: false, toolCalls: false }, {
      contextWindowTokens: 8192, memorySection: '用户偏好'.repeat(50),
    });
    expect(prepared.current.text).toContain('用户偏好');
    expect(prepared.current.text).toContain('𐐀');
    expect(prepared.current.text).not.toMatch(/[\uD800-\uDFFF]/u);
    expect(prepared.current.text).not.toContain('更远一页');
    expect(prepared.current.text.endsWith(payload.input)).toBe(true);
    expect(prepared.history.at(-1)?.text).toContain('已有完整回答');
    const { system, messages } = toModelMessages(prepared);
    expect(prepared.estimatedTokens).toBe(estimateMessages([{ role: 'system', content: system }, ...messages]));
    expect(prepared.estimatedTokens).toBeLessThanOrEqual(prepared.inputBudget);
  });

  it('omits an optional memory section that would crowd out the current page', async () => {
    const { sessionId, documentId } = newSession();
    const payload = request(sessionId, documentId, { kind: 'question', input: '本次提问', nearbyPages: [] });
    const prepared = await prepare(payload, { imageInput: false, toolCalls: false }, {
      memorySection: '画像'.repeat(1100), contextWindowTokens: 8192,
    });
    expect(prepared.current.text).toContain('本次提问');
    expect(prepared.current.text).toContain('当前页文字');
    expect(prepared.current.text).not.toContain('画像');
    expect(prepared.estimatedTokens).toBeLessThanOrEqual(prepared.inputBudget);
  });

  it('does not clip mandatory material to make an undersized window appear usable', async () => {
    const { sessionId, documentId } = newSession();
    const payload = request(sessionId, documentId, {
      kind: 'question', currentPage: { pageNumber: 8, text: '必读'.repeat(1100) },
    });
    await expect(prepare(payload, { toolCalls: false }, { contextWindowTokens: 8192 })).rejects.toThrow(ChatContextBudgetError);
  });

  it('uses one consistent image reservation for mandatory and optional images', async () => {
    vi.stubEnv('MODEL_IMAGE_TOKENS', 'not-a-budget');
    const { sessionId, documentId } = newSession();
    const payload = request(sessionId, documentId, { nearbyPages: [{ pageNumber: 9, image: jpeg, text: '' }] });
    const prepared = await prepare(payload, {}, { contextWindowTokens: 28_000 });
    expect(prepared.current.image).toBe(png);
    expect(prepared.current.extraImages).toEqual([]);
    expect(prepared.current.text).not.toContain('【图片 2】');
    const { system, messages } = toModelMessages(prepared);
    expect(prepared.estimatedTokens).toBe(estimateMessages([{ role: 'system', content: system }, ...messages]));
    expect(prepared.estimatedTokens).toBeLessThanOrEqual(prepared.inputBudget);
  });

  it('numbers screenshots from the first actual image when the page is moved into the history', async () => {
    for (const pageImage of [undefined, png]) {
      const { sessionId, documentId } = newSession();
      addTurn(sessionId, 8, '上个问题', '上个回答');
      const payload = request(sessionId, documentId, {
        kind: 'question', currentPage: { pageNumber: 8, text: '同一节', image: pageImage },
      });
      const prepared = await prepare(payload, {}, { screenshots: [jpeg, jpeg] });
      expect(prepared.history[0].image).toBe(pageImage);
      expect(prepared.current.image).toBeNull();
      expect(prepared.current.text).toContain(pageImage ? '截图 1 见图片 2；截图 2 见图片 3' : '截图 1 见图片 1；截图 2 见图片 2');
      const { system, messages } = toModelMessages(prepared);
      expect(prepared.estimatedTokens).toBe(estimateMessages([{ role: 'system', content: system }, ...messages]));
      const last = messages.at(-1)?.content as Array<{ type: string }>;
      expect(last.filter(part => part.type === 'file')).toHaveLength(2);
    }
  });

  it('sends no image parts anywhere when image input is disabled', async () => {
    const { sessionId, documentId } = newSession();
    const payload = request(sessionId, documentId);
    const prepared = await prepare(payload, { imageInput: false });
    expect(prepared.current.image).toBeNull();
    expect(prepared.current.extraImages).toEqual([]);
    expect(prepared.current.text).not.toContain('【图片 1】');
    const { messages } = toModelMessages(prepared);
    const serialized = JSON.stringify(messages);
    expect(serialized).not.toContain('"type":"file"');
  });
});

describe('nearby page reference deduplication', () => {
  it('renders the page material inside the first message of a consecutive same-page run', async () => {
    const { sessionId, documentId } = newSession();
    addTurn(sessionId, 8, '第一个问题', '第一个回答');
    addTurn(sessionId, 8, '第二个问题', '第二个回答');
    const payload = request(sessionId, documentId, { kind: 'question', input: '继续追问。' });
    const prepared = await prepare(payload);
    const withMaterial = prepared.history.filter(entry => entry.text.includes('【课件材料：第 8 页】'));
    expect(withMaterial).toHaveLength(1);
    expect(withMaterial[0].image).toBe(png);
    expect(prepared.history[0].text).toContain('第一个问题');
    expect(prepared.history[0].text).toContain('【图片 1】');
    expect(prepared.history[1].text).toBe('【第 8 页；已完成】\n第一个回答');
    expect(prepared.current.text).toContain('【当前引用：第 8 页（课件内容见上文第 8 页材料）】');
    expect(prepared.current.text).not.toContain('【课件材料：第 8 页】');
    expect(prepared.current.image).toBeNull();
  });

  it('renders the moved page material as text when image input is disabled', async () => {
    const { sessionId, documentId } = newSession();
    addTurn(sessionId, 8, '第一个问题', '第一个回答');
    const payload = request(sessionId, documentId, { kind: 'question', input: '继续追问。' });
    const prepared = await prepare(payload, { imageInput: false });
    const withMaterial = prepared.history.filter(entry => entry.text.includes('【课件材料：第 8 页】'));
    expect(withMaterial).toHaveLength(1);
    expect(withMaterial[0].image).toBeUndefined();
    expect(withMaterial[0].text).toContain('当前页文字');
    expect(prepared.current.text).toContain('【当前引用：第 8 页');
    expect(prepared.current.image).toBeNull();
  });

  it('keeps nearby pages in the current turn when the explain page material moved to history', async () => {
    const { sessionId, documentId } = newSession();
    addTurn(sessionId, 8, '上一轮同页问题', '上一轮同页回答');
    const payload = request(sessionId, documentId, {
      kind: 'explain', input: '再讲一次。',
      nearbyPages: [{ pageNumber: 7, text: '第 7 页文字' }, { pageNumber: 9, text: '', image: jpeg }],
    });
    const prepared = await prepare(payload);
    expect(prepared.current.text).toContain('【当前引用：第 8 页');
    expect(prepared.current.text).not.toContain('【课件材料：第 8 页】');
    expect(prepared.current.text).toContain('【课件材料：第 7 页】');
    expect(prepared.current.text).toContain('【课件材料：第 9 页】');
    expect(prepared.current.image).toBeNull();
    expect(prepared.current.extraImages).toEqual([jpeg]);
    expect(prepared.history[0].text).toContain('【图片 1】');
    expect(prepared.current.text).toContain('【图片 2】');
  });

  it('resends the material when a different page is the latest reference', async () => {
    const { sessionId, documentId } = newSession();
    addTurn(sessionId, 8, '更早的第八页问题', '更早的第八页回答');
    addTurn(sessionId, 7, '最近是第七页', '第七页回答');
    const payload = request(sessionId, documentId, { kind: 'question', input: '回到第八页。' });
    const prepared = await prepare(payload);
    expect(prepared.current.text).toContain('【课件材料：第 8 页】');
    expect(prepared.current.text).not.toContain('【当前引用：');
    expect(prepared.current.image).toBe(png);
    expect(prepared.history.every(entry => !entry.image)).toBe(true);
  });

  it('resends the material when the run start was already compacted', async () => {
    const { sessionId, documentId } = newSession();
    for (let index = 1; index <= 4; index += 1) addTurn(sessionId, 8, `旧问题${index}`, `旧回答${index}`);
    const payload = request(sessionId, documentId, { kind: 'question', input: '继续问第八页。' });
    const prepared = await prepare(payload, {}, { forceCompaction: true });
    expect(prepared.history[0].text.startsWith('[EARLIER CONVERSATION CHECKPOINT]')).toBe(true);
    expect(prepared.current.text).toContain('【课件材料：第 8 页】');
    expect(prepared.current.image).toBe(png);
    expect(prepared.history.every(entry => !entry.image)).toBe(true);
  });
});

describe('history visible to the model', () => {
  it('drops replaced explanations and turns about later pages', async () => {
    const { sessionId, documentId } = newSession();
    const explain = (requestId: string, text: string, status: 'done' | 'failed') => {
      appendChatMessage(server.db, { sessionId, conversationId: null, role: 'user', text: '讲解本页', kind: 'explain', page: 8, requestId, status: 'done' });
      appendChatMessage(server.db, { sessionId, conversationId: null, role: 'assistant', text, kind: 'explain', page: 8, requestId, status });
    };
    explain('old', '旧讲解', 'done');
    explain('new', '新讲解', 'done');
    addTurn(sessionId, 10, '后页问题', '后页回答');
    const payload = request(sessionId, documentId, { kind: 'question', input: '再问一次。' });
    const prepared = await prepare(payload);
    const history = prepared.history.map(entry => entry.text).join('\n');
    expect(history).toContain('新讲解');
    expect(history).not.toContain('旧讲解');
    expect(history).not.toContain('后页回答');
  });

  it('does not compact when only the protected recent turns exceed the history budget', async () => {
    const { sessionId, documentId } = newSession();
    const long = '很长的回答'.repeat(3000);
    addTurn(sessionId, 8, '问题一', long);
    addTurn(sessionId, 8, '问题二', long);
    const payload = request(sessionId, documentId, { kind: 'question', input: '问题三' });
    const prepared = await prepare(payload);
    expect(prepared.history.some(entry => entry.text.startsWith('[EARLIER CONVERSATION CHECKPOINT]'))).toBe(false);
    expect(prepared.history.filter(entry => entry.role === 'user')).toHaveLength(2);
  });
});

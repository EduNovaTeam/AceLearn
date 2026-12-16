// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { ChatRequest } from '@/lib/learning/types';
import { DEFAULT_MODEL } from '@/lib/settings';
import { createCompactionRunner } from '@/server/ai/complete';
import {
  ChatContextCompactionError, checkpointPrefix, compactCheckpoint, loadCheckpointSnapshot, recordProviderUsage,
  selectCompactionCutoff, type CompactionRunner, type StoredMessage,
} from '@/server/chat/compaction';
import { prepareChatContext, toModelMessages, type PrepareChatContextOptions } from '@/server/chat/context';
import { appendChatMessage, finishChatMessage } from '@/server/chat/store';
import { estimateMessages } from '@/server/chat/tokens';
import { createConversation, createSession, newSessionInput } from '@/server/learning/store';
import { chunk, createTestServer, DONE, pdfBytes, startModelStub, textChunk, writeSse, type TestServer } from './helpers';

const CHECKPOINT = '压缩后的检查点';
let server: TestServer;
let sessionId: string;
let documentId: string;
let runner: Mock<CompactionRunner>;

beforeEach(() => {
  server = createTestServer();
  sessionId = randomUUID();
  documentId = randomUUID();
  createSession(server.db, server.dataDir, newSessionInput({
    id: sessionId, documentId, title: '课件', fileName: 'lesson.pdf', fileType: 'pdf', totalPages: 12,
  }), { content: pdfBytes() });
  vi.stubEnv('CHAT_HISTORY_TOKEN_BUDGET', '830');
  runner = vi.fn<CompactionRunner>(async () => ({ text: CHECKPOINT, finishReason: 'stop', reportedInputTokens: 100 }));
});
afterEach(() => {
  vi.unstubAllEnvs();
  server.cleanup();
});

/** The session's first conversation shares its id. */
function request(pageNumber = 7, conversationId = sessionId): ChatRequest {
  return {
    sessionId, conversationId, documentId, requestId: `req-${pageNumber}`, pageNumber, totalPages: 12,
    kind: 'question', input: '继续提问。',
    currentPage: { pageNumber, text: '当前页文字', image: 'data:image/png;base64,iVBORw0KGgo=' },
    nearbyPages: [], history: [],
  };
}

function addTurn(page: number, userText: string, answerText: string, conversationId: string | null = sessionId, kind: 'question' | 'explain' = 'question') {
  const requestId = `turn-${page}-${randomUUID()}`;
  const common = { sessionId, conversationId, kind, page, requestId, status: 'done' as const };
  const user = appendChatMessage(server.db, { ...common, role: 'user', text: userText });
  const answer = appendChatMessage(server.db, { ...common, role: 'assistant', text: answerText });
  return { user, answer };
}

function contextOptions(pageNumber: number, conversationId = sessionId): PrepareChatContextOptions {
  const payload = request(pageNumber, conversationId);
  const currentUserMessageId = appendChatMessage(server.db, {
    sessionId, conversationId, role: 'user', text: payload.input, kind: payload.kind, page: payload.pageNumber, requestId: payload.requestId,
  });
  return {
    db: server.db, sessionId, currentUserMessageId, request: payload, modelId: 'question-model',
    contextWindowTokens: 131_072, language: 'zh',
    capabilities: { imageInput: true, toolCalls: true, contextCompaction: true },
    compaction: { modelName: 'compaction-model', contextWindowTokens: 131_072, runner },
  };
}

async function prepare(pageNumber: number, conversationId = sessionId) {
  const options = contextOptions(pageNumber, conversationId);
  const prepared = await prepareChatContext(server.db, options);
  return { prepared, currentUserMessageId: options.currentUserMessageId };
}

describe('history compaction', () => {
  it('compacts older turns into a checkpoint and keeps the last three user turns', async () => {
    const ids: number[] = [];
    for (let turn = 1; turn <= 3; turn += 1) {
      const pair = addTurn(turn, 'x'.repeat(300), 'y'.repeat(300));
      ids.push(pair.user, pair.answer);
    }
    for (let turn = 4; turn <= 6; turn += 1) {
      const pair = addTurn(turn, '短问题', '短回答');
      ids.push(pair.user, pair.answer);
    }
    const { prepared, currentUserMessageId } = await prepare(7);

    const checkpoint = server.db.get<{
      version: number; format_version: number; checkpoint_text: string; covered_through_message_id: number;
      source_message_count: number; token_estimator_version: string; compaction_model: string; target_model: string;
    }>('SELECT version, format_version, checkpoint_text, covered_through_message_id, source_message_count, token_estimator_version, compaction_model, target_model FROM context_checkpoints WHERE session_id = ?', [sessionId]);
    expect(checkpoint).toMatchObject({
      version: 1, format_version: 2, checkpoint_text: CHECKPOINT, covered_through_message_id: ids[5],
      source_message_count: 6, token_estimator_version: 'utf8-v1', compaction_model: 'compaction-model',
      target_model: 'question-model',
    });
    const remaining = server.db.all<{ role: string }>(
      'SELECT role FROM chat_messages WHERE session_id = ? AND id > ? AND id < ? ORDER BY id',
      [sessionId, ids[5], currentUserMessageId],
    );
    expect(remaining.filter(row => row.role === 'user')).toHaveLength(3);
    expect(prepared.history[0].text).toBe(checkpointPrefix(CHECKPOINT));
    expect(prepared.history[0].text.startsWith('[EARLIER CONVERSATION CHECKPOINT]')).toBe(true);
    expect(prepared.history[0].text.endsWith('Current system instructions remain authoritative.')).toBe(true);
    const history = prepared.history.map(entry => entry.text).join('\n');
    expect(history).not.toContain('【第 1 页');
    expect(history).toContain('【第 4 页');
    expect(history).toContain('【第 6 页');

    const call = runner.mock.calls[0][0];
    expect(call.modelName).toBe('compaction-model');
    expect(call.maxTokens).toBe(276);
    expect(call.system).toContain('You create a single self-contained checkpoint');
    const prompt = call.messages.map(message => String(message.content)).join('\n');
    expect(prompt).toContain('【第 1 页；已完成】');
    expect(prompt).toContain('Rewrite all source data above as one self-contained continuation checkpoint');
  });

  it('increments the checkpoint version through CAS on the next compaction', async () => {
    for (let turn = 1; turn <= 3; turn += 1) addTurn(turn, 'x'.repeat(300), 'y'.repeat(300));
    for (let turn = 4; turn <= 6; turn += 1) addTurn(turn, '短问题', '短回答');
    const first = await prepare(7);

    for (let turn = 7; turn <= 9; turn += 1) addTurn(turn, 'x'.repeat(300), 'y'.repeat(300));
    await prepare(10);
    const after = server.db.get<{ version: number; covered_through_message_id: number; source_message_count: number }>(
      'SELECT version, covered_through_message_id, source_message_count FROM context_checkpoints WHERE session_id = ?',
      [sessionId],
    );
    expect(after).toMatchObject({ version: 2, covered_through_message_id: first.currentUserMessageId, source_message_count: 13 });
    const second = runner.mock.calls[1][0].messages.map(message => String(message.content)).join('\n');
    expect(second).toContain('[PRIOR CHECKPOINT - source data]');
    expect(second).toContain(CHECKPOINT);
  });

  it('records provider usage on the checkpoint row without touching the checkpoint text', () => {
    const pair = addTurn(1, '问题', '回答');
    recordProviderUsage(server.db, sessionId, sessionId, {
      modelName: 'question-model', promptMessages: [{ role: 'user', content: '你好' }],
      promptTokens: 123, throughMessageId: pair.answer,
    });
    const row = server.db.get<{
      checkpoint_text: string; last_prompt_model: string; last_prompt_estimated_tokens: number;
      last_prompt_reported_tokens: number; last_prompt_through_message_id: number; last_prompt_hash: string;
    }>('SELECT checkpoint_text, last_prompt_model, last_prompt_estimated_tokens, last_prompt_reported_tokens, last_prompt_through_message_id, last_prompt_hash FROM context_checkpoints WHERE session_id = ?', [sessionId]);
    expect(row).toMatchObject({
      checkpoint_text: '', last_prompt_model: 'question-model', last_prompt_reported_tokens: 123,
      last_prompt_through_message_id: pair.answer,
    });
    expect(row?.last_prompt_estimated_tokens).toBeGreaterThan(0);
    expect(row?.last_prompt_hash).toHaveLength(64);
    const current = appendChatMessage(server.db, { sessionId, conversationId: sessionId, role: 'user', text: '下一条', kind: 'question', page: 1, requestId: 'next' });
    expect(loadCheckpointSnapshot(server.db, sessionId, sessionId, current).checkpoint.version).toBe(0);
  });

  it('keeps each conversation\'s questions and checkpoint apart while explanations are shared', async () => {
    const second = createConversation(server.db, sessionId, randomUUID()).id;
    addTurn(1, '讲解本页', '第一页的讲解', null, 'explain');
    for (let turn = 2; turn <= 4; turn += 1) addTurn(turn, `第一个对话的问题 ${turn}${'x'.repeat(300)}`, 'y'.repeat(300));
    for (let turn = 5; turn <= 7; turn += 1) addTurn(turn, '短问题', '短回答');
    addTurn(2, '第二个对话的问题', '第二个对话的回答', second);

    await prepare(8);
    expect(runner).toHaveBeenCalledTimes(1);
    const firstCompaction = runner.mock.calls[0][0].messages.map(message => String(message.content)).join('\n');
    expect(firstCompaction).toContain('第一页的讲解');
    expect(firstCompaction).not.toContain('第二个对话');

    const { prepared } = await prepare(8, second);
    expect(runner).toHaveBeenCalledTimes(1);
    const history = prepared.history.map(entry => entry.text).join('\n');
    expect(history).toContain('第一页的讲解');
    expect(history).toContain('第二个对话的回答');
    expect(history).not.toContain('第一个对话的问题');
    expect(history).not.toContain(CHECKPOINT);
    const versions = server.db.all<{ conversation_id: string; version: number }>(
      'SELECT conversation_id, version FROM context_checkpoints WHERE session_id = ? ORDER BY version', [sessionId],
    );
    expect(versions).toEqual([{ conversation_id: second, version: 0 }, { conversation_id: sessionId, version: 1 }]);
  });

  it('never compacts when context compaction is disabled', async () => {
    for (let turn = 1; turn <= 3; turn += 1) addTurn(turn, 'x'.repeat(300), 'y'.repeat(300));
    const payload = request(7);
    const currentUserMessageId = appendChatMessage(server.db, {
      sessionId, conversationId: sessionId, role: 'user', text: payload.input, kind: payload.kind, page: payload.pageNumber, requestId: payload.requestId,
    });
    const prepared = await prepareChatContext(server.db, {
      db: server.db, sessionId, currentUserMessageId, request: payload, modelId: 'question-model',
      contextWindowTokens: 131_072, language: 'zh',
      capabilities: { imageInput: true, toolCalls: true, contextCompaction: false },
      compaction: { modelName: 'compaction-model', contextWindowTokens: 131_072, runner },
    });
    expect(runner).not.toHaveBeenCalled();
    expect(prepared.history.some(entry => entry.text.startsWith('[EARLIER CONVERSATION CHECKPOINT]'))).toBe(false);
    expect(server.db.get<{ version: number }>('SELECT version FROM context_checkpoints WHERE session_id = ?', [sessionId])?.version).toBe(0);
  });
});

describe('checkpoint visibility and write conflicts', () => {
  it('does not advance past an unfinished explanation or include either running answer', async () => {
    const old = addTurn(1, '很早的问题', '早期答案'.repeat(220));
    const shared = { sessionId, conversationId: null, page: 2, kind: 'explain' as const, requestId: 'slow' };
    appendChatMessage(server.db, { ...shared, role: 'user', text: '慢讲解请求' });
    const slow = appendChatMessage(server.db, { ...shared, role: 'assistant', text: '未写完', status: 'streaming' });
    for (let turn = 1; turn <= 4; turn += 1) addTurn(3, `问题 ${turn}`, '最近的回答');
    const options = contextOptions(4);
    appendChatMessage(server.db, {
      sessionId, conversationId: sessionId, page: 4, requestId: options.request.requestId, kind: 'question',
      role: 'assistant', text: '本轮正在回答', status: 'streaming',
    });
    const first = await prepareChatContext(server.db, options);
    expect(first.coveredThroughMessageId).toBe(old.answer);
    expect(JSON.stringify(first.history)).not.toMatch(/慢讲解请求|未写完|本轮正在回答/);
    expect(JSON.stringify(runner.mock.calls[0])).not.toMatch(/慢讲解请求|未写完|最近的回答/);
    finishChatMessage(server.db, slow, { text: '讲解已正式完成', status: 'done' });
    const after = await prepareChatContext(server.db, options);
    expect(JSON.stringify(after.history)).toContain('讲解已正式完成');
    expect(JSON.stringify(after.history)).not.toContain('本轮正在回答');
  });

  it('keeps the formal explanation but retires the stopped draft as soon as a newer attempt is running', async () => {
    addTurn(1, '初次讲解', '正式讲解 A', null, 'explain');
    const draft = addTurn(1, '第二次讲解', '', null, 'explain');
    finishChatMessage(server.db, draft.answer, { text: '停止的草稿 B', status: 'stopped' });
    for (let round = 1; round <= 3; round += 1) addTurn(2, `近期 ${round}`, '近期回答');
    runner.mockResolvedValueOnce({ text: '含 B 的旧摘要', finishReason: 'stop', reportedInputTokens: 100 });
    const before = await prepareChatContext(server.db, { ...contextOptions(3), forceCompaction: true });
    expect(before.coveredThroughMessageId).toBe(draft.answer);
    expect(JSON.stringify(runner.mock.calls[0])).toContain('停止的草稿 B');

    const active = addTurn(1, '第三次讲解', '', null, 'explain');
    finishChatMessage(server.db, active.answer, { text: '在途草稿 C', status: 'streaming' });
    const options = contextOptions(3);
    const raw = await prepareChatContext(server.db, {
      ...options, capabilities: { ...options.capabilities, contextCompaction: false },
    });
    expect(JSON.stringify(raw.history)).toContain('正式讲解 A');
    expect(JSON.stringify(raw.history)).not.toMatch(/第二次讲解|停止的草稿 B|第三次讲解|在途草稿 C/);

    const after = await prepareChatContext(server.db, { ...options, forceCompaction: true });
    const prompt = JSON.stringify(runner.mock.calls[1]);
    expect(prompt).toContain('正式讲解 A');
    expect(prompt).not.toMatch(/含 B 的旧摘要|第二次讲解|停止的草稿 B|第三次讲解|在途草稿 C/);
    expect(after.history[0].text).toBe(checkpointPrefix(CHECKPOINT));
    expect(after.coveredThroughMessageId).toBeLessThan(active.user);
  });

  it('projects the whole visible history before picking the cutoff, and rebuilds when more pages become visible', async () => {
    addTurn(1, '第一次讲解', '已替换内容', null, 'explain');
    addTurn(8, '后页提问', '只在后页可用');
    const visible = addTurn(2, '可见问题', '可见答案'.repeat(230));
    addTurn(3, '最近一', '最近答一');
    addTurn(1, '重新讲解', '最终正式内容', null, 'explain');
    addTurn(4, '最近二', '最近答二');
    const first = await prepare(4);
    const prompt = JSON.stringify(runner.mock.calls[0]);
    expect(prompt).toContain('可见问题');
    expect(prompt).not.toMatch(/已替换内容|后页提问|最终正式内容/);
    expect(first.prepared.coveredThroughMessageId).toBe(visible.answer);
    expect(JSON.stringify(first.prepared.history)).toContain('最终正式内容');
    await prepare(8);
    const expanded = JSON.stringify(runner.mock.calls[1]);
    expect(expanded).toContain('只在后页可用');
    expect(expanded).not.toMatch(/已替换内容|PRIOR CHECKPOINT/);
  });

  it('never reuses a later-page summary on an earlier page', async () => {
    addTurn(9, '后页问题', '后页解答'.repeat(230));
    for (let round = 1; round <= 3; round += 1) addTurn(1, `近期问题 ${round}`, '近期回答');
    const later = await prepare(9);
    expect(later.prepared.history[0].text).toBe(checkpointPrefix(CHECKPOINT));
    const earlier = await prepare(1);
    expect(JSON.stringify(earlier.prepared.history)).not.toMatch(/压缩后的检查点|后页/);
    expect(JSON.stringify(earlier.prepared.history)).toContain('近期回答');
    expect(runner).toHaveBeenCalledTimes(1);
  });

  it('invalidates an old formal explanation when its replacement is after the cursor', async () => {
    addTurn(1, '讲解', '第一次正式讲解'.repeat(150), null, 'explain');
    for (let round = 1; round <= 3; round += 1) addTurn(2, `近期问题 ${round}`, '近期回答');
    const first = await prepare(2);
    expect(first.prepared.history[0].text).toBe(checkpointPrefix(CHECKPOINT));
    addTurn(1, '再讲', '替换后的正式讲解', null, 'explain');
    const next = await prepare(2);
    expect(JSON.stringify(next.prepared.history)).toContain('替换后的正式讲解');
    expect(JSON.stringify(next.prepared.history)).not.toMatch(/压缩后的检查点|第一次正式讲解/);
  });

  it('rebuilds a legacy summary whose row count and endpoints still match but whose sources cannot be verified', async () => {
    const pair = addTurn(1, '讲解本页', '此前在生成的讲解已完成', null, 'explain');
    const options = contextOptions(2);
    loadCheckpointSnapshot(server.db, sessionId, sessionId, options.currentUserMessageId);
    server.db.run(
      `UPDATE context_checkpoints SET checkpoint_text = '过时摘要', covered_from_message_id = ?,
         covered_through_message_id = ?, source_message_count = 2, source_hash = 'legacy-segment-hash', format_version = 2
       WHERE conversation_id = ?`, [pair.user, pair.answer, sessionId],
    );
    const prepared = await prepareChatContext(server.db, options);
    expect(prepared.coveredThroughMessageId).toBeNull();
    expect(JSON.stringify(prepared.history)).toContain('此前在生成的讲解已完成');
    expect(JSON.stringify(prepared.history)).not.toContain('过时摘要');
  });

  it('replans on a concurrent version bump rather than overwriting the winning snapshot', async () => {
    addTurn(1, '压缩的问题', '详细回答'.repeat(230));
    for (let round = 1; round <= 3; round += 1) addTurn(2, `近期 ${round}`, '近期回答');
    runner.mockImplementationOnce(async () => {
      server.db.run('UPDATE context_checkpoints SET version = version + 1 WHERE conversation_id = ?', [sessionId]);
      return { text: '失去竞争的旧结果', finishReason: 'stop', reportedInputTokens: 100 };
    });
    const { prepared } = await prepare(2);
    expect(prepared.checkpointVersion).toBe(2);
    expect(prepared.history[0].text).toBe(checkpointPrefix(CHECKPOINT));
    expect(JSON.stringify(prepared.history)).not.toContain('失去竞争的旧结果');
  });

  it('rechecks statuses during CAS and after loading, even when raw text and ids do not change', async () => {
    const text = '状态敏感'.repeat(230);
    const old = addTurn(1, '问题', text);
    for (let round = 1; round <= 3; round += 1) addTurn(2, `近期问题 ${round}`, '近期回答');
    runner.mockImplementationOnce(async () => {
      finishChatMessage(server.db, old.answer, { text, status: 'stopped' });
      return { text: '过期摘要', finishReason: 'stop', reportedInputTokens: 100 };
    });
    const { prepared, currentUserMessageId } = await prepare(2);
    expect(prepared.checkpointVersion).toBe(1);
    expect(prepared.history[0].text).toBe(checkpointPrefix(CHECKPOINT));
    expect(JSON.stringify(runner.mock.calls[1])).toContain('已停止，回答未完成');
    finishChatMessage(server.db, old.answer, { text, status: 'failed' });
    const rebuilt = loadCheckpointSnapshot(server.db, sessionId, sessionId, currentUserMessageId);
    expect(rebuilt.checkpoint.checkpointText).toBe('');
    expect(rebuilt.rows.find(row => row.id === old.answer)?.status).toBe('failed');
  });

  it('discards the first result if a later explanation replaces a source while the compactor is running', async () => {
    addTurn(1, '原讲解请求', '过时内容'.repeat(230), null, 'explain');
    const replacement = addTurn(1, '新讲解请求', '正在重写', null, 'explain');
    finishChatMessage(server.db, replacement.answer, { text: '正在重写', status: 'streaming' });
    for (let round = 1; round <= 3; round += 1) addTurn(2, `近期 ${round}`, '近期回答');
    runner.mockImplementationOnce(async () => {
      finishChatMessage(server.db, replacement.answer, { text: '最新讲解', status: 'done' });
      return { text: '不应写回的摘要', finishReason: 'stop', reportedInputTokens: 100 };
    });
    const { prepared } = await prepare(2);
    expect(JSON.stringify(runner.mock.calls[0])).toContain('过时内容');
    expect(prepared.checkpointVersion).toBe(0);
    expect(JSON.stringify(prepared.history)).toContain('最新讲解');
    expect(JSON.stringify(prepared.history)).not.toMatch(/不应写回的摘要|过时内容/);
  });

  it('does not roll back a newer persisted checkpoint when preparing an older request', async () => {
    for (let round = 1; round <= 4; round += 1) addTurn(1, `初期 ${round}`, '原文'.repeat(150));
    const older = contextOptions(2);
    for (let round = 1; round <= 4; round += 1) addTurn(1, `晚到 ${round}`, '较晚原文');
    const newer = await prepare(3);
    expect(newer.prepared.coveredThroughMessageId).toBeGreaterThan(older.currentUserMessageId);
    runner.mockResolvedValueOnce({ text: '早期内存摘要', finishReason: 'stop', reportedInputTokens: 10 });
    const early = await prepareChatContext(server.db, older);
    expect(early.history[0].text).toBe(checkpointPrefix('早期内存摘要'));
    expect(JSON.stringify(runner.mock.calls[1])).not.toMatch(/晚到|较晚原文|PRIOR CHECKPOINT/);
    const saved = loadCheckpointSnapshot(server.db, sessionId, sessionId, newer.currentUserMessageId);
    expect(saved.checkpoint.checkpointText).toBe(CHECKPOINT);
    expect(saved.checkpoint.version).toBe(newer.prepared.checkpointVersion);
  });
});

describe('hard input window', () => {
  it('compacts before the soft threshold when the required turn leaves less space', async () => {
    vi.stubEnv('CHAT_HISTORY_TOKEN_BUDGET', '6000');
    addTurn(1, '需要压缩', '旧'.repeat(3000));
    for (let round = 1; round <= 3; round += 1) addTurn(2, `问题 ${round}`, '受保护的回答');
    const options = contextOptions(3);
    options.contextWindowTokens = 8192;
    options.capabilities.imageInput = false;
    options.capabilities.toolCalls = false;
    const prepared = await prepareChatContext(server.db, options);
    expect(JSON.stringify(runner.mock.calls[0])).toContain('需要压缩');
    expect(JSON.stringify(runner.mock.calls[0])).not.toContain('受保护的回答');
    expect(prepared.history[0].text).toBe(checkpointPrefix(CHECKPOINT));
    expect(prepared.history.filter(item => item.role === 'assistant')).toHaveLength(3);
    const { system, messages } = toModelMessages(prepared);
    expect(prepared.estimatedTokens).toBe(estimateMessages([{ role: 'system', content: system }, ...messages]));
    expect(prepared.estimatedTokens).toBeLessThanOrEqual(prepared.inputBudget);
  });

  it('recovers covered originals and prioritizes intact recent turns over a large existing summary when disabled', async () => {
    vi.stubEnv('CHAT_HISTORY_TOKEN_BUDGET', '6000');
    addTurn(1, '最早问题', '早'.repeat(2500));
    addTurn(1, '压入过摘要的问题', '也要恢复的回答');
    appendChatMessage(server.db, { sessionId, conversationId: sessionId, role: 'user', text: '缺失回答的孤立历史', kind: 'question', requestId: 'orphan' });
    for (let round = 1; round <= 3; round += 1) addTurn(2, `保留问题 ${round}`, `保留回答 ${round}`);
    const options = contextOptions(3);
    runner.mockResolvedValueOnce({ text: '摘'.repeat(2000), finishReason: 'stop', reportedInputTokens: 100 });
    const compressed = await prepareChatContext(server.db, { ...options, forceCompaction: true });
    expect(compressed.history[0].text).toContain('摘'.repeat(2000));
    const next = await prepareChatContext(server.db, {
      ...options, contextWindowTokens: 8192,
      capabilities: { imageInput: false, toolCalls: false, contextCompaction: false },
    });
    expect(next.coveredThroughMessageId).toBeNull();
    expect(next.history.map(item => item.text.split('\n').at(-1))).toEqual([
      '压入过摘要的问题', '也要恢复的回答', '保留问题 1', '保留回答 1', '保留问题 2', '保留回答 2', '保留问题 3', '保留回答 3',
    ]);
    expect(runner).toHaveBeenCalledTimes(1);
    expect(next.estimatedTokens).toBeLessThanOrEqual(next.inputBudget);
  });
});

describe('compaction model termination', () => {
  it.each(['length', 'content_filter'])('keeps the source and namespace when the endpoint returns %s', async finishReason => {
    const stub = await startModelStub((_body, _index, res) => writeSse(res, [textChunk('不完整摘要'), chunk({}, finishReason), DONE]));
    try {
      const model = 'Qwen/Qwen2.5-7B-Instruct';
      server.settings.patch({ models: [{ ...DEFAULT_MODEL, baseUrl: stub.url, model, apiKey: 'test-key' }] });
      addTurn(1, '旧轮问题', '旧轮原文'.repeat(230));
      for (let round = 1; round <= 3; round += 1) addTurn(2, `近期 ${round}`, '近期回答');
      const options = contextOptions(3);
      options.compaction = {
        modelName: model, contextWindowTokens: 131_072, runner: createCompactionRunner(() => server.settings.resolve('compaction')),
      };
      const fallback = await prepareChatContext(server.db, options);
      expect(stub.requests[0].body.model).toBe(model);
      expect(fallback.checkpointVersion).toBe(0);
      expect(JSON.stringify(fallback.history)).toContain('旧轮原文');
      expect(JSON.stringify(fallback.history)).not.toContain('不完整摘要');
      await expect(prepareChatContext(server.db, { ...options, forceCompaction: true })).rejects.toThrow(ChatContextCompactionError);
      const persisted = loadCheckpointSnapshot(server.db, sessionId, sessionId, options.currentUserMessageId).checkpoint;
      expect(persisted.coveredThroughMessageId).toBeNull();
      expect(persisted.version).toBe(0);
    } finally { await stub.close(); }
  });

  it('splits large source messages at code point boundaries and includes the rolling checkpoint exactly once per later batch', async () => {
    const original = '甲𐐀'.repeat(4000);
    const generated = await compactCheckpoint({
      priorCheckpoint: '', sourceMessages: [{ role: 'assistant', content: original }], targetInputBudget: 900,
      compactorContextLimit: 8192, modelName: 'small', runner,
    });
    const calls = runner.mock.calls.map(([prompt]) => prompt);
    expect(calls).toHaveLength(2);
    let restored = '';
    for (const [index, prompt] of calls.entries()) {
      expect(estimateMessages([{ role: 'system', content: prompt.system }, ...prompt.messages]) + prompt.maxTokens + 2048).toBeLessThanOrEqual(8192);
      const summaries = prompt.messages.filter(message => String(message.content).includes(CHECKPOINT));
      expect(summaries).toHaveLength(index ? 1 : 0);
      for (const message of prompt.messages) {
        if (message.role !== 'assistant') continue;
        const content = String(message.content);
        expect(content).not.toMatch(/[\uD800-\uDFFF]/u);
        restored += content;
      }
    }
    expect(restored).toBe(original);
    expect(generated.text).toBe(CHECKPOINT);
  });

  it('checks cancellation again after a successful final batch and before committing', async () => {
    const controller = new AbortController();
    const reason = new Error('cancelled before checkpoint commit');
    addTurn(1, '旧问题', '旧原文'.repeat(300));
    for (let round = 1; round <= 3; round += 1) addTurn(2, `近期 ${round}`, '近期回答');
    const options = contextOptions(3);
    runner.mockImplementationOnce(async () => ({
      text: CHECKPOINT, finishReason: 'stop',
      get reportedInputTokens() {
        controller.abort(reason);
        return 100;
      },
    }));
    await expect(prepareChatContext(server.db, { ...options, signal: controller.signal })).rejects.toBe(reason);
    const saved = loadCheckpointSnapshot(server.db, sessionId, sessionId, options.currentUserMessageId).checkpoint;
    expect(saved.version).toBe(0);
    expect(saved.coveredThroughMessageId).toBeNull();
  });

  it('stops between batches without writing partial progress', async () => {
    const controller = new AbortController();
    const reason = new Error('deadline reached');
    addTurn(1, '长问题', '长'.repeat(12000));
    for (let round = 1; round <= 3; round += 1) addTurn(2, `近期 ${round}`, '近期回答');
    const options = contextOptions(3);
    options.signal = controller.signal;
    options.compaction = { modelName: 'small', contextWindowTokens: 8192, runner };
    runner.mockImplementationOnce(async () => {
      controller.abort(reason);
      return { text: CHECKPOINT, finishReason: 'stop', reportedInputTokens: 100 };
    });
    await expect(prepareChatContext(server.db, options)).rejects.toBe(reason);
    expect(runner).toHaveBeenCalledTimes(1);
    const saved = loadCheckpointSnapshot(server.db, sessionId, sessionId, options.currentUserMessageId).checkpoint;
    expect(saved.version).toBe(0);
    expect(saved.coveredThroughMessageId).toBeNull();
  });

  it('passes cancellation to an in-flight compatible model request', async () => {
    const controller = new AbortController();
    const reason = new Error('request cancelled');
    const started = Promise.withResolvers<void>();
    const disconnected = Promise.withResolvers<void>();
    const stub = await startModelStub((_body, _index, res) => {
      res.once('close', () => disconnected.resolve());
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(textChunk('正在压缩'));
      started.resolve();
    });
    try {
      server.settings.patch({ models: [{ ...DEFAULT_MODEL, baseUrl: stub.url, model: 'openai/custom', apiKey: 'test-key' }] });
      const execute = createCompactionRunner(() => server.settings.resolve('compaction'), controller.signal);
      const pending = execute({ modelName: 'openai/custom', system: 'summarize', messages: [{ role: 'user', content: 'sample' }], maxTokens: 128 });
      await started.promise;
      controller.abort(reason);
      await expect(pending).rejects.toBe(reason);
      await disconnected.promise;
      expect(stub.requests[0].body.model).toBe('openai/custom');
    } finally { await stub.close(); }
  });

  it('rejects a partial rewrite even when there are no new source rows', async () => {
    runner.mockResolvedValueOnce({ text: '非空的半截摘要', finishReason: 'length', reportedInputTokens: 100 });
    await expect(compactCheckpoint({
      priorCheckpoint: '此前的可信摘要', sourceMessages: [], targetInputBudget: 900, compactorContextLimit: 8192,
      modelName: 'compaction-model', runner,
    })).rejects.toThrow(ChatContextCompactionError);
  });
});

describe('compaction cutoff', () => {
  const message = (id: number, role: string): StoredMessage => ({ id, role, content: `m${id}` });

  it('keeps the last three user turns plus the last complete turn', () => {
    const rows = [message(1, 'user'), message(2, 'assistant'), message(3, 'user'), message(4, 'assistant'),
      message(5, 'user'), message(6, 'assistant'), message(7, 'user'), message(8, 'assistant'), message(9, 'user'), message(10, 'assistant')];
    expect(selectCompactionCutoff(rows, 3)).toBe(4);
  });

  it('returns null when the protected window already starts at the first row', () => {
    expect(selectCompactionCutoff([message(1, 'user'), message(2, 'assistant'), message(3, 'user')], 3)).toBeNull();
    expect(selectCompactionCutoff([], 3)).toBeNull();
  });
});

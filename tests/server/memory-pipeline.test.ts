// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createConversation, createSession, deleteConversation, deleteSession, newSessionInput } from '@/server/learning/store';
import * as model from '@/server/ai/complete';
import { MemoryWorker } from '@/server/memory/worker';
import { processProfileConsolidation } from '@/server/memory/phase2';
import { recordUserTurn } from '@/server/memory/record';
import { canonicalProfileUserId, profileSessionId, profileUserId, sessionProfileUserId } from '@/server/memory/namespaces';
import { collectSessionLearningSource, processSessionMemoryJob, runPhase1ForUser, scanEligibleSessions } from '@/server/memory/phase1';
import { enqueuePhase1Job, getSessionMemoryOutput, listSessionMemoryJobs } from '@/server/memory/jobs';
import { ensureCheckpointRow } from '@/server/chat/compaction';
import { prepareChatContext } from '@/server/chat/context';
import { appendChatMessage } from '@/server/chat/store';
import { createTestServer, pdfBytes, type TestServer } from './helpers';

let server: TestServer;
beforeEach(() => { server = createTestServer(); });
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  server.cleanup();
});

function addMessage(sessionId: string, text: string, createdAt = Date.now(), role = 'user'): number {
  const result = server.db.run(
    'INSERT INTO chat_messages (session_id, role, content, status, created_at) VALUES (?, ?, ?, ?, ?)',
    [sessionId, role, JSON.stringify({ text }), 'done', createdAt],
  );
  return result.lastInsertRowid;
}

function createChatSession(title = '课件会话'): string {
  const id = randomUUID();
  createSession(server.db, server.dataDir, newSessionInput({
    id, documentId: randomUUID(), title, fileName: 'lesson.pdf', fileType: 'pdf', totalPages: 10,
  }), { content: pdfBytes() });
  return id;
}

const ROOT = profileUserId(1);

const emptyOutput = { session_summary: '', source_outcome: 'success', candidates: [] };
const emptyCompletion = async () => ({ text: JSON.stringify(emptyOutput), finishReason: 'stop' });
const summaryCompletion = async () => ({ text: JSON.stringify({ ...emptyOutput, session_summary: '准备期末' }), finishReason: 'stop' });

function candidate(sessionId: string, evidenceId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    scope: 'global', fact_type: 'learning_goal', claim: '准备通信原理期末', sensitivity: 'low',
    source_event_ids: [evidenceId], source_session_id: sessionId, confidence: 0.8, structured_payload: {}, valid_until: null, ...overrides,
  };
}

describe('memory namespaces', () => {
  it('keeps the nw-user-<id> / -sess-<id> scheme', () => {
    expect(profileUserId(7)).toBe('nw-user-7');
    expect(profileSessionId(7, 3)).toBe('nw-user-7-sess-3');
    expect(canonicalProfileUserId('nw-user-7-sess-3')).toBe('nw-user-7');
    expect(sessionProfileUserId('nw-user-7-sess-3', 9)).toBe('nw-user-7-sess-9');
  });
});

describe('recordUserTurn', () => {
  it('writes a session learning event and enqueues phase-1 when memory is on', () => {
    const sessionId = createChatSession();
    const messageId = addMessage(sessionId, '这一页为什么用单位圆？');
    const result = recordUserTurn(server.db, {
      chatSessionId: sessionId, messageId, text: '这一页为什么用单位圆？', memoryEnabled: true,
    });
    expect(result.enqueued).toBe(true);
    const event = server.db.get<{ user_id: string; event_type: string; source_message_id: string }>(
      'SELECT user_id, event_type, source_message_id FROM memory_learning_events');
    expect(event).toEqual({
      user_id: profileSessionId(1, sessionId), event_type: 'user_question',
      source_message_id: `chat_message:${messageId}`,
    });
    const jobs = listSessionMemoryJobs(server.db, ROOT);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ kind: 'phase1', job_key: sessionId, status: 'pending', input_generation: 1 });
  });

  it('leaves the event but does not enqueue when memory is off, and skips empty text', () => {
    const sessionId = createChatSession();
    recordUserTurn(server.db, { chatSessionId: sessionId, messageId: addMessage(sessionId, '第一问'), text: '第一问', memoryEnabled: false });
    expect(server.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM memory_learning_events')?.count).toBe(1);
    expect(listSessionMemoryJobs(server.db, ROOT)).toHaveLength(0);
    const empty = recordUserTurn(server.db, { chatSessionId: sessionId, messageId: 999, text: '   ', memoryEnabled: true });
    expect(empty).toMatchObject({ enqueued: false, reason: 'empty_text' });
  });
});

describe('Phase-1 eligibility', () => {
  it('does not extract a title from an idle document or an empty response', async () => {
    const opened = createChatSession('只打开了文件');
    const empty = createChatSession();
    const past = Date.now() - 7_200_000;
    server.db.run('UPDATE sessions SET updated_at = ?, last_used_at = ?', [past, past]);
    addMessage(empty, '  \n', past, 'assistant');
    const completion = vi.fn(emptyCompletion);
    expect(scanEligibleSessions(server.db, ROOT)).toEqual([]);
    await runPhase1ForUser(server.db, ROOT, completion);
    expect(listSessionMemoryJobs(server.db, ROOT)).toEqual([]);
    await processSessionMemoryJob(server.db, ROOT, opened, { completion });
    expect(completion).not.toHaveBeenCalled();
  });

  it('accepts idle sessions and sessions with 12 new messages, not a fresh session', () => {
    const fresh = createChatSession();
    addMessage(fresh, '刚问的一句');
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const idle = createChatSession();
    addMessage(idle, '两小时前', old.getTime());
    server.db.run('UPDATE sessions SET updated_at = ?, last_used_at = ? WHERE id = ?', [old.getTime(), old.getTime(), idle]);
    const busy = createChatSession();
    for (let index = 0; index < 12; index += 1) addMessage(busy, `第 ${index + 1} 问`);

    const eligible = scanEligibleSessions(server.db, ROOT, { limit: 20 });
    expect(eligible).toContain(idle);
    expect(eligible).toContain(busy);
    expect(eligible).not.toContain(fresh);
  });
});

describe('Phase-1 extraction', () => {
  it('keeps the newest learning event and message ahead of older evidence even within one second', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const sessionId = createChatSession();
    const question = (text: string) => {
      const messageId = addMessage(sessionId, text);
      const event = recordUserTurn(server.db, { chatSessionId: sessionId, text, messageId, memoryEnabled: true });
      return { messageId, eventId: event.eventId };
    };
    const oldest = question('旧'.repeat(5900));
    question('中'.repeat(5900));
    const last = question('请始终用中文回答');
    const answer = addMessage(sessionId, '答'.repeat(8000), Date.now(), 'assistant');
    const source = collectSessionLearningSource(server.db, ROOT, sessionId, { sourceCharBudget: 8000 });
    expect(source.evidence_ids).toContain(`learning_event:${last.eventId}`);
    expect(source.evidence_ids).toContain(`chat_message:${last.messageId}`);
    expect(source.evidence_ids).not.toContain(`learning_event:${oldest.eventId}`);
    expect(source.source_cursor).toBe(answer);
    expect(source.evidence_ids).toContain(`chat_message:${answer}`);
    expect(source.evidence.reduce((sum, entry) => sum + Array.from(JSON.stringify(entry)).length, 0)).toBeLessThanOrEqual(8000);
  });

  it('includes the message represented by the cursor even when escaping pushes it over budget', () => {
    const sessionId = createChatSession();
    addMessage(sessionId, '较早的消息');
    const latest = addMessage(sessionId, '请使用英文' + '"'.repeat(8000));
    const source = collectSessionLearningSource(server.db, ROOT, sessionId, { sourceCharBudget: 8000 });
    expect(source.source_cursor).toBe(latest);
    const entry = source.evidence.find(item => item.source_id === `chat_message:${latest}`);
    expect(entry?.text).toMatch(/^请使用英文/);
    expect(Array.from(JSON.stringify(entry)).length).toBeLessThanOrEqual(8000);
  });

  it('collects bounded evidence with checkpoint + messages', () => {
    const sessionId = createChatSession();
    const first = addMessage(sessionId, '我希望用中文讲解。');
    ensureCheckpointRow(server.db, sessionId, sessionId);
    server.db.run(
      'UPDATE context_checkpoints SET checkpoint_text = ?, covered_through_message_id = ?, version = 1 WHERE session_id = ?',
      ['用户希望用中文。', first, sessionId],
    );
    const source = collectSessionLearningSource(server.db, ROOT, sessionId);
    expect(source.source_session_id).toBe(sessionId);
    expect(source.evidence_ids).toContain('chat_message:' + first);
    expect(source.evidence_ids.some(id => id.startsWith('checkpoint:'))).toBe(true);
    expect(source.source_fingerprint).toHaveLength(64);
    expect(source.input_watermark).toContain(source.source_updated_at);
  });

  it('does not claim a skipped later-page question was covered by a sparse checkpoint', async () => {
    const sessionId = createChatSession();
    const turn = (page: number, requestId: string, text: string) => {
      const common = { sessionId, conversationId: sessionId, kind: 'question' as const, page, requestId };
      const user = appendChatMessage(server.db, { ...common, role: 'user', text });
      const answer = appendChatMessage(server.db, { ...common, role: 'assistant', text: `第 ${page} 页回答` });
      return { user, answer };
    };
    const skipped = turn(8, 'later-page', '第八页的疑问');
    const included = turn(2, 'visible', '第二页的疑问');
    for (let round = 1; round <= 3; round += 1) turn(3, `recent-${round}`, '近期问题');
    const current = turn(4, 'current', '当前问题');
    const prepared = await prepareChatContext(server.db, {
      db: server.db, sessionId, currentUserMessageId: current.user, modelId: 'question', language: 'zh', contextWindowTokens: 131_072,
      capabilities: { contextCompaction: true, imageInput: false, toolCalls: false }, forceCompaction: true,
      request: {
        sessionId, conversationId: sessionId, documentId: 'lesson', requestId: 'current', kind: 'question', pageNumber: 4,
        totalPages: 10, currentPage: { pageNumber: 4, text: '本页' }, nearbyPages: [], input: '当前问题', history: [],
      },
      compaction: {
        modelName: 'compactor', contextWindowTokens: 131_072,
        runner: async ({ messages }) => {
          const source = JSON.stringify(messages);
          expect(source).toContain('第二页的疑问');
          expect(source).not.toContain('第八页的疑问');
          return { text: '第二页摘要', finishReason: 'stop', reportedInputTokens: 100 };
        },
      },
    });
    expect(prepared.coveredThroughMessageId).toBe(included.answer);
    const { evidence } = collectSessionLearningSource(server.db, ROOT, sessionId);
    expect(evidence).toContainEqual(expect.objectContaining({ kind: 'chat_context_checkpoint', text: '第二页摘要' }));
    const skippedItem = evidence.find(item => item.source_id === `chat_message:${skipped.user}`);
    expect(skippedItem?.text).toBe('第八页的疑问');
    expect(skippedItem?.covered_by_checkpoint).not.toBe(true);
  });

  it('drops illegal candidates and persists only the valid one, then enqueues phase-2', async () => {
    const sessionId = createChatSession();
    const first = addMessage(sessionId, '我希望用中文讲解，先给结论再推导。');
    addMessage(sessionId, '好的，我们来看单位圆。', Date.now(), 'assistant');
    const evidenceId = `chat_message:${first}`;
    const mixed = {
      source_outcome: 'success', session_summary: '用户偏好中文、先结论后推导。',
      candidates: [
        candidate(sessionId, evidenceId, { fact_type: 'mastery_score', claim: '掌握 0.9' }),
        candidate(sessionId, 'chat_message:999999'),
        candidate(sessionId, evidenceId, { claim: '我的银行卡密码' }),
        candidate(sessionId, evidenceId, {
          claim: '准备通信原理期末', structured_payload: { goal: '通信原理期末', mastery_score: 1 },
        }),
      ],
    };
    const completion = async () => ({ text: JSON.stringify(mixed), finishReason: 'stop' });
    const result = await processSessionMemoryJob(server.db, ROOT, sessionId, { completion });
    expect(result.outcome).toBe('succeeded');
    const output = server.db.get<{ candidates_json: string; session_summary: string; source_cursor: number }>(
      'SELECT candidates_json, session_summary, source_cursor FROM session_memory_outputs WHERE source_session_id = ?', [sessionId]);
    const stored = JSON.parse(String(output?.candidates_json)) as Array<Record<string, unknown>>;
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      candidate_id: `session-${sessionId}-candidate-4`, fact_type: 'learning_goal',
      claim: '准备通信原理期末', scope: 'global', sensitivity: 'low', source_session_id: sessionId,
    });
    expect(stored[0]?.['structured_payload']).toEqual({ goal: '通信原理期末' });
    expect(output?.session_summary).toBe('用户偏好中文、先结论后推导。');
    const phase2 = server.db.get<{ status: string }>(
      "SELECT status FROM memory_jobs WHERE kind = 'phase2' AND user_id = ?", [ROOT]);
    expect(phase2?.status).toBe('pending');
    expect(listSessionMemoryJobs(server.db, ROOT).find(job => job.kind === 'phase1'))
      .toMatchObject({ status: 'succeeded', last_outcome: 'succeeded' });
  });

  it('advances the cursor without queuing consolidation on the first valid empty extraction', async () => {
    const sessionId = createChatSession();
    let cursor = 0;
    for (let n = 0; n < 12; n++) cursor = addMessage(sessionId, `随便聊聊 ${n}`);
    const result = await processSessionMemoryJob(server.db, ROOT, sessionId, { completion: emptyCompletion });
    expect(result.outcome).toBe('succeeded_no_output');
    expect(getSessionMemoryOutput(server.db, ROOT, sessionId)).toBeNull();
    expect(listSessionMemoryJobs(server.db, ROOT)).toEqual([expect.objectContaining({ kind: 'phase1', last_success_cursor: cursor })]);
    const messageId = addMessage(sessionId, '刚刚又问一句');
    recordUserTurn(server.db, { chatSessionId: sessionId, messageId, text: '刚刚又问一句', memoryEnabled: true });
    expect(scanEligibleSessions(server.db, ROOT)).toEqual([]);
    for (let n = 0; n < 11; n++) addMessage(sessionId, `继续提问 ${n}`);
    expect(scanEligibleSessions(server.db, ROOT)).toEqual([sessionId]);
  });

  it('withdraws the previous output and requeues consolidation on a later valid empty extraction', async () => {
    const sessionId = createChatSession();
    addMessage(sessionId, '准备期末');
    await processSessionMemoryJob(server.db, ROOT, sessionId, { completion: summaryCompletion });
    expect(getSessionMemoryOutput(server.db, ROOT, sessionId)?.session_summary).toBe('准备期末');
    const first = await processProfileConsolidation(server.db, ROOT, {
      completion: async () => ({ text: JSON.stringify({ decisions: [], memory_summary: '' }), finishReason: 'stop' }),
    });
    expect(first.outcome).toBe('succeeded');
    const cursor = addMessage(sessionId, '不准备了');
    const result = await processSessionMemoryJob(server.db, ROOT, sessionId, { completion: emptyCompletion });
    expect(result.outcome).toBe('succeeded_no_output');
    expect(getSessionMemoryOutput(server.db, ROOT, sessionId)).toBeNull();
    expect(listSessionMemoryJobs(server.db, ROOT)).toMatchObject([
      { kind: 'phase1', last_success_cursor: cursor }, { kind: 'phase2', status: 'pending' },
    ]);
  });

  it.each([{}, { ...emptyOutput, source_outcome: 'fail' }, { ...emptyOutput, candidates: [{}] }])(
    'retries invalid or failed extractions without losing the last output: %j', async payload => {
      const sessionId = createChatSession();
      const cursor = addMessage(sessionId, '准备期末');
      await processSessionMemoryJob(server.db, ROOT, sessionId, { completion: summaryCompletion });
      const previous = getSessionMemoryOutput(server.db, ROOT, sessionId);
      addMessage(sessionId, '再说一下');
      const result = await processSessionMemoryJob(server.db, ROOT, sessionId, {
        completion: async () => ({ text: JSON.stringify(payload), finishReason: 'stop' }),
      });
      expect(result).toMatchObject({ outcome: 'failed', job_status: 'backoff', retry_remaining: 2 });
      expect(previous?.session_summary).toBe('准备期末');
      expect(getSessionMemoryOutput(server.db, ROOT, sessionId)).toEqual(previous);
      expect(listSessionMemoryJobs(server.db, ROOT)[0]?.last_success_cursor).toBe(cursor);
    },
  );

  it('recovers messages written without an enqueue and stops scanning after binding the original cursor', async () => {
    const sessionId = createChatSession();
    const past = Date.now() - 7_200_000;
    const cursor = addMessage(sessionId, '上一轮讲解', past);
    const completion = vi.fn(emptyCompletion);
    await runPhase1ForUser(server.db, ROOT, completion);
    server.db.run("UPDATE memory_jobs SET last_success_cursor = 0 WHERE kind = 'phase1'");
    await runPhase1ForUser(server.db, ROOT, completion);
    expect(listSessionMemoryJobs(server.db, ROOT)[0].last_success_cursor).toBe(cursor);
    expect(scanEligibleSessions(server.db, ROOT)).toEqual([]);
    expect(completion).toHaveBeenCalledTimes(1);
    const next = addMessage(sessionId, '补充讲解', past, 'assistant');
    await runPhase1ForUser(server.db, ROOT, completion);
    expect(listSessionMemoryJobs(server.db, ROOT)[0].last_success_cursor).toBe(next);
    expect(completion).toHaveBeenCalledTimes(2);
  });

  it('does not lose a new turn received while an older extraction is running', async () => {
    const sessionId = createChatSession();
    const first = addMessage(sessionId, '之前的问题');
    const result = await processSessionMemoryJob(server.db, ROOT, sessionId, {
      completion: async () => {
        const messageId = addMessage(sessionId, '新的问题');
        recordUserTurn(server.db, { chatSessionId: sessionId, messageId, text: '新的问题', memoryEnabled: true });
        return emptyCompletion();
      },
    });
    expect(result).toMatchObject({ outcome: 'succeeded_no_output', pending_newer_input: true });
    expect(listSessionMemoryJobs(server.db, ROOT)[0]).toMatchObject({ status: 'pending', last_success_cursor: first });
    expect(scanEligibleSessions(server.db, ROOT, { cursorThreshold: 1 })).toEqual([sessionId]);
  });

  it('cannot recreate a job or output if a session closes during the batch', async () => {
    const ids = [createChatSession(), createChatSession()];
    for (const id of ids) addMessage(id, '较早的消息', Date.now() - 7_200_000);
    const completion = vi.fn(async () => {
      for (const id of ids) deleteSession(server.db, server.dataDir, id);
      return summaryCompletion();
    });
    await runPhase1ForUser(server.db, ROOT, completion);
    expect(completion).toHaveBeenCalledTimes(1);
    expect(listSessionMemoryJobs(server.db, ROOT)).toEqual([]);
    expect(server.db.get('SELECT 1 FROM session_memory_outputs')).toBeUndefined();
  });
});

describe('memory worker lifecycle', () => {
  function workerWithPendingRequest() {
    server.settings.patch({ capabilities: { memory: true } });
    server.settings.seedFromEnvironment({ DECKRUSH_MODEL_BASE_URL: 'http://127.0.0.1:9/v1', DECKRUSH_MODEL_ID: 'local' });
    const worker = new MemoryWorker(server.db, server.settings);
    server.context.memoryWorker = worker;
    const pending = Promise.withResolvers<model.CompletionResult>();
    const request = vi.spyOn(model, 'completeText').mockReturnValue(pending.promise);
    return { worker, request };
  }

  it('prunes orphaned jobs left in older databases without model work', async () => {
    const { worker, request } = workerWithPendingRequest();
    enqueuePhase1Job(server.db, ROOT, randomUUID());
    await worker.scan();
    expect(listSessionMemoryJobs(server.db, ROOT)).toEqual([]);
    expect(request).not.toHaveBeenCalled();
    await worker.stop();
  });

  it('drops pending extraction after the last populated conversation closes, but keeps prior output and other sessions', async () => {
    const id = createChatSession();
    appendChatMessage(server.db, { sessionId: id, conversationId: id, role: 'user', text: '准备期末' });
    await processSessionMemoryJob(server.db, ROOT, id, { completion: summaryCompletion });
    const prior = getSessionMemoryOutput(server.db, ROOT, id);
    expect(prior?.session_summary).toBe('准备期末');
    const other = createChatSession();
    addMessage(other, '新问题');
    for (const key of [id, other]) enqueuePhase1Job(server.db, ROOT, key);
    createConversation(server.db, id, randomUUID());
    deleteConversation(server.db, server.dataDir, id, id);
    addMessage(id, '  \n ', Date.now(), 'assistant');
    server.settings.patch({ capabilities: { memory: true } });
    const worker = new MemoryWorker(server.db, server.settings);
    await worker.scan();
    expect(listSessionMemoryJobs(server.db, ROOT).filter(job => job.kind === 'phase1').map(job => job.job_key)).toEqual([other]);
    expect(getSessionMemoryOutput(server.db, ROOT, id)).toEqual(prior);
    expect(server.db.get('SELECT 1 FROM sessions WHERE id = ?', [id])).toBeDefined();
    await worker.stop();
  });

  it('interrupts an in-flight extraction from settings and never starts the next session or consolidation', async () => {
    const { worker, request } = workerWithPendingRequest();
    const prior = createChatSession();
    addMessage(prior, '准备期末');
    await processSessionMemoryJob(server.db, ROOT, prior, { completion: summaryCompletion });
    for (const id of [createChatSession(), createChatSession()]) {
      addMessage(id, '期末考试', Date.now() - 7_200_000);
      enqueuePhase1Job(server.db, ROOT, id);
    }
    const pending = worker.scan();
    expect(request).toHaveBeenCalledTimes(1);
    const response = await server.app.request('/api/settings', {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ capabilities: { memory: false } }),
    });
    expect(response.status).toBe(200);
    await pending;
    expect(request.mock.calls[0][1].abortSignal?.aborted).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
    const jobs = listSessionMemoryJobs(server.db, ROOT).filter(job => job.source_session_id !== prior);
    expect(jobs.map(job => job.kind)).toEqual(['phase1', 'phase1', 'phase2']);
    for (const job of jobs) expect(job).toMatchObject({ status: 'pending', retry_remaining: 3, ownership_token: null });
    await worker.stop();
  });

  it('stops a consolidation even without a scanner timer or cooperative transport, releasing its heartbeat and lease', async () => {
    vi.useFakeTimers();
    const { worker, request } = workerWithPendingRequest();
    const id = createChatSession();
    addMessage(id, '准备期末');
    await processSessionMemoryJob(server.db, ROOT, id, { completion: summaryCompletion });
    const pending = worker.scan();
    await Promise.resolve();
    expect(request).toHaveBeenCalledTimes(1);
    await worker.stop();
    await pending;
    expect(request.mock.calls[0][1].abortSignal?.aborted).toBe(true);
    expect(listSessionMemoryJobs(server.db, ROOT)[1]).toMatchObject({
      kind: 'phase2', status: 'pending', retry_remaining: 3, ownership_token: null, lease_expires_at: null,
    });
    expect(server.db.get('SELECT status FROM consolidation_runs')).toMatchObject({ status: 'paused' });
    expect(vi.getTimerCount()).toBe(0);
    expect(worker.wake()).toBe(false);
  });

  it('times out a stuck consolidation without advancing its baseline', async () => {
    vi.useFakeTimers();
    vi.stubEnv('MODEL_TIMEOUT_MS', '1000');
    const { worker, request } = workerWithPendingRequest();
    const id = createChatSession();
    addMessage(id, '准备期末');
    await processSessionMemoryJob(server.db, ROOT, id, { completion: summaryCompletion });
    const pending = worker.scan();
    await vi.advanceTimersByTimeAsync(1000);
    await pending;
    expect(request.mock.calls[0][1].abortSignal?.aborted).toBe(true);
    expect(listSessionMemoryJobs(server.db, ROOT)[1]).toMatchObject({
      kind: 'phase2', status: 'backoff', retry_remaining: 2, lease_expires_at: null, ownership_token: null,
    });
    expect(server.db.get('SELECT status FROM consolidation_runs')).toMatchObject({ status: 'failed' });
    expect(server.db.get('SELECT 1 FROM selection_snapshots WHERE is_successful_baseline = 1')).toBeUndefined();
    await worker.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('times out a stuck extraction and retries rather than treating the deadline as an operator pause', async () => {
    vi.useFakeTimers();
    vi.stubEnv('MODEL_TIMEOUT_MS', '1000');
    const { worker, request } = workerWithPendingRequest();
    addMessage(createChatSession(), '准备期末', Date.now() - 7_200_000);
    const pending = worker.scan();
    await vi.advanceTimersByTimeAsync(1000);
    await pending;
    expect(request.mock.calls[0][1].abortSignal?.aborted).toBe(true);
    expect(listSessionMemoryJobs(server.db, ROOT)[0]).toMatchObject({
      status: 'backoff', retry_remaining: 2, ownership_token: null, lease_expires_at: null,
    });
    await worker.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});

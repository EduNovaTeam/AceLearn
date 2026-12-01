// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSession, newSessionInput } from '@/server/learning/store';
import { recordUserTurn } from '@/server/memory/record';
import { canonicalProfileUserId, profileSessionId, profileUserId, sessionProfileUserId } from '@/server/memory/namespaces';
import { collectSessionLearningSource, processSessionMemoryJob, scanEligibleSessions } from '@/server/memory/phase1';
import { listSessionMemoryJobs } from '@/server/memory/jobs';
import { ensureCheckpointRow } from '@/server/chat/compaction';
import { createTestServer, pdfBytes, type TestServer } from './helpers';

let server: TestServer;
beforeEach(() => { server = createTestServer(); });
afterEach(() => server.cleanup());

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

function candidate(evidenceId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    scope: 'global', fact_type: 'learning_goal', claim: '准备通信原理期末', sensitivity: 'low',
    source_event_ids: [evidenceId], source_session_id: 'session-1', confidence: 0.8, ...overrides,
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

  it('drops illegal candidates and persists only the valid one, then enqueues phase-2', async () => {
    const sessionId = createChatSession();
    const first = addMessage(sessionId, '我希望用中文讲解，先给结论再推导。');
    addMessage(sessionId, '好的，我们来看单位圆。', Date.now(), 'assistant');
    const evidenceId = `chat_message:${first}`;
    const mixed = {
      source_outcome: 'success', session_summary: '用户偏好中文、先结论后推导。',
      candidates: [
        candidate(evidenceId, { fact_type: 'mastery_score', claim: '掌握 0.9' }),
        candidate('chat_message:999999'),
        candidate(evidenceId, { claim: '我的银行卡密码' }),
        candidate(evidenceId, {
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

  it('removes an old output and does not enqueue phase-2 when a new source has no output', async () => {
    const sessionId = createChatSession();
    addMessage(sessionId, '随便聊聊。');
    const completion = async () => ({
      text: JSON.stringify({ session_summary: '', source_outcome: 'success', candidates: [] }), finishReason: 'stop',
    });
    const result = await processSessionMemoryJob(server.db, ROOT, sessionId, { completion });
    expect(result.outcome).toBe('succeeded_no_output');
    expect(server.db.get('SELECT 1 FROM session_memory_outputs WHERE source_session_id = ?', [sessionId])).toBeUndefined();
    expect(server.db.get("SELECT 1 FROM memory_jobs WHERE kind = 'phase2'")).toBeUndefined();
  });
});

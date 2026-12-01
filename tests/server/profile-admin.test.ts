// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSession, newSessionInput } from '@/server/learning/store';
import { profileUserId } from '@/server/memory/namespaces';
import { insertAudit, saveMemoryChunk, upsertProfileFact } from '@/server/memory/repository';
import { createTestServer, pdfBytes, type TestServer } from './helpers';

let server: TestServer;
beforeEach(() => { server = createTestServer(); });
afterEach(() => server.cleanup());

const ROOT = profileUserId(1);

async function patch(factId: string, body: unknown): Promise<Response> {
  return server.app.request(`/api/profile/profile-slots/${factId}`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
}

async function restore(factId: string, body: unknown): Promise<Response> {
  return server.app.request(`/api/profile/profile-slots/${factId}/restore`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
}

function insertSlotRow(slotKey: string, factType: string, content: string, status = 'active'): string {
  const id = `fact-${Math.random().toString(36).slice(2)}`;
  const now = '2026-11-19T10:00:00Z';
  server.db.run(
    `INSERT INTO profile_facts
      (id, user_id, fact_type, content, structured_payload, confidence, sensitivity, source_event_ids,
       provider_refs, status, valid_from, created_at, updated_at, memory_pipeline_managed, injectable, slot_key)
     VALUES (?, ?, ?, ?, '{}', 0.7, 'low', '[]', '[]', ?, ?, ?, ?, 0, 1, ?)`,
    [id, ROOT, factType, content, status, now, now, now, slotKey],
  );
  return id;
}

function auditActions(): string[] {
  return server.db.all<{ action: string }>('SELECT action FROM memory_audit_logs WHERE user_id = ? ORDER BY created_at', [ROOT])
    .map(row => String(row.action));
}

describe('GET /api/profile', () => {
  it('returns user / profile_slots / profile_slot_families / memory_chunks', async () => {
    const goal = upsertProfileFact(server.db, {
      userId: ROOT, factType: 'learning_goal', content: '准备通信原理期末', confidence: 0.8,
      sourceEventIds: ['chat_message:1', 'chat_message:2'],
    });
    const paused = upsertProfileFact(server.db, {
      userId: ROOT, factType: 'language_preference', content: '偏好中文讲解', confidence: 0.6,
    });
    server.db.run("UPDATE profile_facts SET status = 'outdated', updated_at = '2026-11-20T10:00:00Z' WHERE id = ?", [paused.id]);
    saveMemoryChunk(server.db, ROOT, { summary: '用户喜欢例子', chunkType: 'harness_memory' });
    server.settings.patch({ capabilities: { memory: true, personalization: false } });

    const response = await server.app.request('/api/profile');
    expect(response.status).toBe(200);
    const { data } = await response.json() as { data: Record<string, unknown> };
    expect(Object.keys(data).sort()).toEqual(['memory_chunks', 'profile_slot_families', 'profile_slots', 'user']);
    expect((data['user'] as Record<string, unknown>)).toMatchObject({ memory_enabled: 1, personalization_enabled: 0 });
    expect((data['memory_chunks'] as Array<Record<string, unknown>>)[0]).toMatchObject({ summary: '用户喜欢例子' });
    expect((data['profile_slot_families'] as Array<Record<string, unknown>>)[0]).toMatchObject({ family: 'identity' });
    expect(data['profile_slot_families']).toHaveLength(9);

    const slots = data['profile_slots'] as Array<Record<string, unknown>>;
    expect(slots).toHaveLength(2);
    const goalSlot = slots.find(slot => slot['fact_id'] === goal.id)!;
    expect(goalSlot).toMatchObject({
      slot_key: 'goal.learning', family: 'goal', label: '学习目标', value: '准备通信原理期末',
      status: 'active', evidence_count: 2, managed_by: 'agent',
    });
    expect(Object.keys(goalSlot).sort()).toEqual([
      'confidence', 'effective_confidence', 'evidence_count', 'fact_id', 'fact_type', 'family',
      'family_label', 'label', 'managed_by', 'slot_key', 'status', 'superseded', 'updated_at', 'value',
    ]);
    expect(slots[0]?.['status']).toBe('active');
    expect(slots[1]?.['status']).toBe('outdated');
  });
});

describe('profile slot management', () => {
  it('restores a paused row and deactivates the active sibling', async () => {
    const paused = insertSlotRow('goal.learning', 'learning_goal', '准备期末', 'outdated');
    const sibling = insertSlotRow('goal.learning', 'learning_goal', '准备期中考', 'active');
    const response = await patch(paused, { status: 'active' });
    expect(response.status).toBe(200);
    const { data } = await response.json() as { data: Record<string, unknown> };
    expect(data['status']).toBe('active');
    expect(data['injectable']).toBe(1);
    expect(data['cross_slot_superseded_ids']).toEqual([sibling]);
    expect(server.db.get<{ status: string }>('SELECT status FROM profile_facts WHERE id = ?', [sibling])?.status).toBe('outdated');
    expect(auditActions()).toContain('deactivate_slot_sibling');
  });

  it('edits a paused row in place, keeps its status, and records the superseded value', async () => {
    const factId = insertSlotRow('goal.learning', 'learning_goal', '旧目标', 'outdated');
    insertSlotRow('goal.learning', 'learning_goal', '兄弟目标', 'active');
    const response = await patch(factId, { value: '新目标' });
    const { data } = await response.json() as { data: Record<string, unknown> };
    expect(data['id']).toBe(factId);
    expect(data['content']).toBe('新目标');
    expect(data['status']).toBe('outdated');
    expect((data['structured_payload'] as Record<string, unknown>)['superseded']).toEqual([
      expect.objectContaining({ content: '旧目标', reason: 'slot_replaced' }),
    ]);
    expect(data['cross_slot_superseded_ids']).toEqual([]);
  });

  it('clamps confidence and rejects empty, bad status, bad delta and missing facts', async () => {
    const factId = insertSlotRow('goal.learning', 'learning_goal', '目标', 'active');
    server.db.run('UPDATE profile_facts SET confidence = 0.95 WHERE id = ?', [factId]);
    expect(((await (await patch(factId, { confidence_delta: 0.5 })).json() as { data: Record<string, unknown> }).data['confidence'])).toBe(0.99);
    expect(((await (await patch(factId, { confidence_delta: -2 })).json() as { data: Record<string, unknown> }).data['confidence'])).toBe(0.05);

    expect(await (await patch(factId, {})).json()).toEqual({ ok: false, error: '没有可更新的内容。' });
    expect((await patch(factId, { status: 'conflicted' })).status).toBe(400);
    expect(await (await patch(factId, { status: 'conflicted' })).json()).toEqual({ ok: false, error: '不支持的画像条目状态。' });
    expect(await (await patch(factId, { confidence_delta: 'abc' })).json()).toEqual({ ok: false, error: 'invalid_confidence_delta' });
    const missing = await patch('nope', { status: 'active' });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ ok: false, error: '画像条目不存在。' });
  });

  it('restores a historical value and consumes the chain entry', async () => {
    const factId = insertSlotRow('goal.learning', 'learning_goal', '当前目标', 'outdated');
    server.db.run('UPDATE profile_facts SET structured_payload = ? WHERE id = ?', [
      JSON.stringify({ superseded: [
        { content: '最早目标', at: '2026-11-01T00:00:00Z' },
        { content: '中间目标', at: '2026-11-10T00:00:00Z' },
      ] }), factId,
    ]);
    const response = await restore(factId, { index: 1 });
    const { data } = await response.json() as { data: Record<string, unknown> };
    expect(data['content']).toBe('中间目标');
    expect(data['status']).toBe('outdated');
    expect((data['structured_payload'] as Record<string, unknown>)['superseded']).toEqual([
      expect.objectContaining({ content: '当前目标' }),
      expect.objectContaining({ content: '最早目标' }),
    ]);
    expect(await (await restore(factId, { index: 'x' })).json()).toEqual({ ok: false, error: 'invalid_history_index' });
    expect((await restore(factId, { index: 99 })).status).toBe(404);
  });
});

describe('evidence and chunks', () => {
  it('returns evidence items and unlinks an event reference', async () => {
    const sessionId = randomUUID();
    createSession(server.db, server.dataDir, newSessionInput({
      id: sessionId, documentId: randomUUID(), title: '课件', fileName: 'lesson.pdf', fileType: 'pdf', totalPages: 10,
    }), { content: pdfBytes() });
    const messageId = server.db.run(
      'INSERT INTO chat_messages (session_id, role, content, status, created_at) VALUES (?, ?, ?, ?, ?)',
      [sessionId, 'user', JSON.stringify({ text: '我想准备期末' }), 'done', Date.now()],
    ).lastInsertRowid;
    const fact = upsertProfileFact(server.db, {
      userId: ROOT, factType: 'learning_goal', content: '准备通信原理期末', confidence: 0.8,
      sourceEventIds: [`chat_message:${messageId}`],
    });
    insertAudit(server.db, {
      userId: ROOT, action: 'add_profile_fact', objectType: 'user_profile_facts',
      objectId: fact.id, beforeState: {}, afterState: {},
    });
    const response = await server.app.request(`/api/profile/profile-slots/${fact.id}/evidence`);
    const { data } = await response.json() as { data: Record<string, unknown> };
    expect(data['deletable_kinds']).toEqual(['event', 'memory_output', 'superseded']);
    expect((data['evidence'] as Array<Record<string, unknown>>).some(item => item['kind'] === 'audit')).toBe(true);
    expect((data['evidence'] as Array<Record<string, unknown>>).some(item => item['kind'] === 'event')).toBe(true);

    const deleted = await server.app.request(`/api/profile/profile-slots/${fact.id}/evidence`, {
      method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ref: `event:chat_message:${messageId}` }),
    });
    expect(deleted.status).toBe(200);
    expect(((await deleted.json() as { data: Record<string, unknown> }).data)).toMatchObject({
      removed: `event:chat_message:${messageId}`, evidence_count: 0,
    });
  });

  it('deletes a memory chunk and 404s a missing one', async () => {
    const saved = saveMemoryChunk(server.db, ROOT, { summary: '要删除的片段' });
    if ('skipped' in saved) throw new Error('unexpected skip');
    const response = await server.app.request(`/api/profile/memory-chunks/${saved.id}`, { method: 'DELETE' });
    expect(response.status).toBe(200);
    expect(server.db.get('SELECT 1 FROM memory_chunks WHERE id = ?', [saved.id])).toBeUndefined();
    expect((await server.app.request('/api/profile/memory-chunks/nope', { method: 'DELETE' })).status).toBe(404);
  });
});

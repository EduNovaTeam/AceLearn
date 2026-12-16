// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSession, newSessionInput } from '@/server/learning/store';
import { profileUserId } from '@/server/memory/namespaces';
import { recordSectionUsage, renderMemorySection } from '@/server/memory/inject';
import {
  getProfileFactRow, insertAudit, listMemoryChunks, listProfileFacts, rememberProfileFact,
  saveMemoryChunk, upsertProfileFact,
} from '@/server/memory/repository';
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

async function evidenceVersion(factId: string): Promise<string> {
  const response = await server.app.request(`/api/profile/profile-slots/${factId}/evidence`);
  expect(response.status).toBe(200);
  const { data } = await response.json() as { data: { evidence_version: string } };
  return data.evidence_version;
}

async function unlink(factId: string, ref: string, version?: string): Promise<Response> {
  return server.app.request(`/api/profile/profile-slots/${factId}/evidence`, {
    method: 'DELETE', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ref, evidence_version: version }),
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

  it('keeps a disabled preference out of replies until an explicit restore, even across repeated writes', async () => {
    const input = {
      userId: ROOT, factType: 'language_preference', content: '使用中文进行教学和交流',
      confidence: 0.9, sourceMemoryOutputIds: ['first'],
    };
    const { id } = upsertProfileFact(server.db, input);
    expect((await patch(id, { status: 'outdated' })).status).toBe(200);
    upsertProfileFact(server.db, { ...input, sourceMemoryOutputIds: ['second'] });
    upsertProfileFact(server.db, { ...input, content: '偏好中文讲解', status: 'conflicted' });
    expect(rememberProfileFact(server.db, ROOT, { factType: input.factType, content: input.content }))
      .toMatchObject({ skipped: true, reason: 'profile_slot_disabled' });
    expect(listProfileFacts(server.db, ROOT)).toEqual([expect.objectContaining({
      id, content: input.content, status: 'outdated', user_disabled: 1, injectable: 0,
    })]);
    expect(renderMemorySection(server.db, { query: '讲解', personalizationEnabled: true }).text).toBe('');
    expect((await patch(id, { status: 'active' })).status).toBe(200);
    expect(getProfileFactRow(server.db, ROOT, id)).toMatchObject({ status: 'active', user_disabled: 0, injectable: 1 });
    expect(renderMemorySection(server.db, { query: '讲解', personalizationEnabled: true }).text).toContain(input.content);
  });

  it('distinguishes automatic expiry, explicit pause and deletion of a slot', async () => {
    const input = {
      userId: ROOT, factType: 'language_preference', content: '请用中文讲解', sourceMemoryOutputIds: ['a'],
    };
    const expired = upsertProfileFact(server.db, { ...input, status: 'outdated', injectable: false });
    expect(upsertProfileFact(server.db, { ...input, sourceMemoryOutputIds: ['b'] }))
      .toMatchObject({ id: expired.id, status: 'active', injectable: 1, user_disabled: 0 });
    expect((await patch(expired.id, { status: 'outdated' })).status).toBe(200);
    const different = { ...input, content: '请用英文讲解', sourceMemoryOutputIds: ['c'] };
    upsertProfileFact(server.db, different);
    expect(listProfileFacts(server.db, ROOT)).toEqual([expect.objectContaining({
      id: expired.id, status: 'outdated', user_disabled: 1, content: input.content,
    })]);
    expect((await patch(expired.id, { status: 'deleted' })).status).toBe(200);
    expect(upsertProfileFact(server.db, different)).toMatchObject({ status: 'active', content: different.content });
    expect(getProfileFactRow(server.db, ROOT, expired.id).status).toBe('deleted');
  });

  it('detaches an edited value from its old support and protects it against replay and cross-slot demotion', async () => {
    const old = upsertProfileFact(server.db, {
      userId: ROOT, factType: 'learning_goal', content: '期末考试（数学）', confidence: 0.9,
      sourceMemoryOutputIds: ['original'], structuredPayload: { goal: '数学' },
    });
    expect((await patch(old.id, { value: '期末考试（物理）' })).status).toBe(200);
    for (const factType of ['learning_goal', 'target_exam']) {
      upsertProfileFact(server.db, { userId: ROOT, factType, content: old.content, sourceMemoryOutputIds: ['replay'] });
    }
    const edited = getProfileFactRow(server.db, ROOT, old.id);
    expect(edited).toMatchObject({
      content: '期末考试（物理）', status: 'active', memory_pipeline_managed: 0,
      source_memory_output_ids: ['original'], active_source_memory_output_ids: [],
    });
    expect(edited.structured_payload).not.toHaveProperty('goal');
    const visible = renderMemorySection(server.db, { query: '期末考试', personalizationEnabled: true }).text;
    expect(visible).toContain('期末考试（物理）');
    expect(visible).not.toContain(old.content);
    const response = await server.app.request(`/api/profile/profile-slots/${old.id}/evidence`);
    const { data } = await response.json() as { data: { evidence: { kind: string }[] } };
    expect(data.evidence.filter(item => item.kind === 'memory_output')).toEqual([]);
  });

  it('rolls back exact parenthesized content without losing the oldest unrelated entry in a full history', async () => {
    const id = insertSlotRow('goal.learning', 'learning_goal', '最早目标');
    for (const value of ['中间目标', '期末考试（数学）', '期末考试（物理）']) {
      expect((await patch(id, { value })).status).toBe(200);
    }
    expect((await restore(id, { index: 0, evidence_version: await evidenceVersion(id) })).status).toBe(200);
    const current = getProfileFactRow(server.db, ROOT, id);
    expect(current.content).toBe('期末考试（数学）');
    expect(current.structured_payload.superseded).toEqual([
      expect.objectContaining({ content: '期末考试（物理）' }),
      expect.objectContaining({ content: '中间目标' }),
      expect.objectContaining({ content: '最早目标' }),
    ]);
    expect((await restore(id, { index: 2, evidence_version: await evidenceVersion(id) })).status).toBe(200);
    expect(getProfileFactRow(server.db, ROOT, id).content).toBe('最早目标');
  });

  it('restores a historical value and consumes the chain entry', async () => {
    const factId = insertSlotRow('goal.learning', 'learning_goal', '当前目标', 'outdated');
    server.db.run('UPDATE profile_facts SET structured_payload = ? WHERE id = ?', [
      JSON.stringify({ superseded: [
        { content: '最早目标', at: '2026-11-01T00:00:00Z' },
        { content: '中间目标', at: '2026-11-10T00:00:00Z' },
      ] }), factId,
    ]);
    const response = await restore(factId, { index: 1, evidence_version: await evidenceVersion(factId) });
    const { data } = await response.json() as { data: Record<string, unknown> };
    expect(data['content']).toBe('中间目标');
    expect(data['status']).toBe('outdated');
    expect((data['structured_payload'] as Record<string, unknown>)['superseded']).toEqual([
      expect.objectContaining({ content: '当前目标' }),
      expect.objectContaining({ content: '最早目标' }),
    ]);
    expect(await (await restore(factId, { index: 'x' })).json()).toEqual({ ok: false, error: 'invalid_history_index' });
    expect((await restore(factId, { index: 99, evidence_version: await evidenceVersion(factId) })).status).toBe(404);
  });
});

describe('evidence and chunks', () => {
  it('rejects stale and unversioned deletion and rollback when another writer shifts a history index in the same second', async () => {
    const now = new Date().toISOString();
    const save = (content: string) => upsertProfileFact(server.db, {
      userId: ROOT, factType: 'learning_goal', content, now, confidence: 0.9,
    });
    const { id } = save('通过英语考试');
    save('准备通信原理期末');
    const stale = await evidenceVersion(id);
    save('完成物理实验');
    const current = await evidenceVersion(id);
    expect(current).not.toBe(stale);
    const before = getProfileFactRow(server.db, ROOT, id);
    for (const version of [stale, undefined]) {
      const deleted = await unlink(id, 'superseded:0', version);
      expect(deleted.status).toBe(409);
      expect(await deleted.json()).toEqual({ ok: false, error: '画像证据已更新，请核对后重试。' });
      const rolledBack = await restore(id, { index: 0, evidence_version: version });
      expect(rolledBack.status).toBe(409);
      expect(getProfileFactRow(server.db, ROOT, id)).toEqual(before);
    }
    expect((await unlink(id, 'superseded:0', current)).status).toBe(200);
    expect(getProfileFactRow(server.db, ROOT, id).structured_payload.superseded)
      .toEqual([expect.objectContaining({ content: '通过英语考试' })]);
    expect((await restore(id, { index: 0, evidence_version: current })).status).toBe(409);
    expect((await restore(id, { index: 0, evidence_version: await evidenceVersion(id) })).status).toBe(200);
    expect(getProfileFactRow(server.db, ROOT, id).content).toBe('通过英语考试');
  });

  it('keeps the decayed confidence on the current slot when a conflict reloads its evidence', async () => {
    const id = insertSlotRow('goal.learning', 'learning_goal', '准备期末');
    const prior = new Date(Date.now() - 200 * 86_400_000).toISOString();
    server.db.run('UPDATE profile_facts SET updated_at = ? WHERE id = ?', [prior, id]);
    const response = await server.app.request(`/api/profile/profile-slots/${id}/evidence`);
    const { data } = await response.json() as { data: { effective_confidence: number } };
    expect(data).toMatchObject({ fact_id: id, value: '准备期末', status: 'active', confidence: 0.7, updated_at: prior });
    expect(data.effective_confidence).toBeGreaterThan(0);
    expect(data.effective_confidence).toBeLessThan(0.7);
  });

  it('ignores usage rewards but catches a changed backing output with an unchanged ID and summary', async () => {
    const now = new Date().toISOString();
    server.db.run(
      `INSERT INTO session_memory_outputs
        (id, user_id, source_session_id, source_fingerprint, source_updated_at, outcome, generated_at)
       VALUES ('output', ?, 'course', 'old', ?, 'succeeded', ?)`, [ROOT, now, now],
    );
    const { id } = upsertProfileFact(server.db, {
      userId: ROOT, factType: 'language_preference', content: '请用中文讲解', confidence: 0.9, sourceMemoryOutputIds: ['output'],
    });
    const initial = await evidenceVersion(id);
    const section = renderMemorySection(server.db, { query: '讲解', personalizationEnabled: true });
    expect(section.text).toContain('请用中文讲解');
    recordSectionUsage(server.db, section);
    expect(getProfileFactRow(server.db, ROOT, id).usage_count).toBe(1);
    expect(await evidenceVersion(id)).toBe(initial);
    server.db.run("UPDATE session_memory_outputs SET source_fingerprint = 'new' WHERE id = 'output'");
    expect((await unlink(id, 'memory_output:output', initial)).status).toBe(409);
    expect(getProfileFactRow(server.db, ROOT, id)).toMatchObject({ status: 'active', active_source_memory_output_ids: ['output'] });
    const refreshed = await evidenceVersion(id);
    expect((await patch(id, { status: 'outdated' })).status).toBe(200);
    expect((await unlink(id, 'memory_output:output', refreshed)).status).toBe(409);
    expect(getProfileFactRow(server.db, ROOT, id)).toMatchObject({ status: 'outdated', active_source_memory_output_ids: ['output'] });
  });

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

    const deleted = await unlink(fact.id, `event:chat_message:${messageId}`, String(data['evidence_version']));
    expect(deleted.status).toBe(200);
    expect(((await deleted.json() as { data: Record<string, unknown> }).data)).toMatchObject({
      removed: `event:chat_message:${messageId}`, evidence_count: 0,
    });
  });

  it('withdraws the replacement when its last live output is unlinked, regardless of old evidence', async () => {
    const { id } = upsertProfileFact(server.db, {
      userId: ROOT, factType: 'language_preference', content: '请用中文讲解', sourceMemoryOutputIds: ['a'],
    });
    upsertProfileFact(server.db, {
      userId: ROOT, factType: 'language_preference', content: '请用英文讲解', sourceMemoryOutputIds: ['b'],
    });
    const response = await unlink(id, 'memory_output:b', await evidenceVersion(id));
    expect(await response.json()).toMatchObject({ ok: true, data: { status: 'outdated' } });
    expect(getProfileFactRow(server.db, ROOT, id)).toMatchObject({
      source_memory_output_ids: ['a'], active_source_memory_output_ids: [], injectable: 0,
    });
    const render = () => renderMemorySection(server.db, { query: '讲解', personalizationEnabled: true }).text;
    expect(render()).toBe('');
    expect((await patch(id, { status: 'active' })).status).toBe(200);
    expect(render()).toContain('请用英文讲解');
    expect(getProfileFactRow(server.db, ROOT, id).memory_pipeline_managed).toBe(0);
  });

  it('preserves parenthesized subjects, course origins and repeated same-course evidence independently', () => {
    const save = (course: string, summary: string, call: string) => saveMemoryChunk(server.db, ROOT, {
      summary, tags: [course], sourceEventIds: [`tool_call:${call}`],
      rawRef: { source: 'chat_tool', chat_session_id: course, call_id: call },
    });
    save('a', '复习第三章（数学）', 'a1');
    save('b', '复习第三章（物理）', 'b1');
    save('a', '复习第三章（物理）', 'a2');
    save('a', ' 复习第三章（数学） ', 'a3');
    const chunks = listMemoryChunks(server.db, ROOT);
    expect(chunks).toHaveLength(3);
    expect(chunks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        summary: '复习第三章（数学）', tags: ['a'], source_event_ids: ['tool_call:a1', 'tool_call:a3'],
        raw_ref: expect.objectContaining({ chat_session_id: 'a', call_id: 'a1' }),
      }),
      expect.objectContaining({
        summary: '复习第三章（物理）', tags: ['a'], source_event_ids: ['tool_call:a2'],
        raw_ref: expect.objectContaining({ chat_session_id: 'a', call_id: 'a2' }),
      }),
      expect.objectContaining({
        summary: '复习第三章（物理）', tags: ['b'], source_event_ids: ['tool_call:b1'],
        raw_ref: expect.objectContaining({ chat_session_id: 'b', call_id: 'b1' }),
      }),
    ]));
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

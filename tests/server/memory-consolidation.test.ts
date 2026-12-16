// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { profileSessionId, profileUserId } from '@/server/memory/namespaces';
import { planConsolidation, boundedSummary, normalizeStageOneOutput } from '@/server/memory/consolidation';
import { slotKeyForFact } from '@/server/memory/catalog';
import type { SessionLearningSource } from '@/server/memory/phase1';
import {
  rememberProfileFact, refreshMemorySummary, saveMemoryChunk, upsertProfileFact,
} from '@/server/memory/repository';
import { createTestServer, type TestServer } from './helpers';

let server: TestServer;
beforeEach(() => { server = createTestServer(); });
afterEach(() => server.cleanup());

const ROOT = profileUserId(1);

function candidate(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    candidate_id: 'session-1-candidate-1', scope: 'global', fact_type: 'learning_goal',
    claim: '准备通信原理期末', structured_payload: {}, confidence: 0.8, sensitivity: 'low',
    source_event_ids: ['chat_message:1'], source_session_id: 'session-1', valid_until: null,
    course_profile_id: null, ...overrides,
  };
}

function fact(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'fact-1', fact_type: 'learning_goal', content: '准备通信原理期末', status: 'active',
    slot_key: 'goal.learning', memory_pipeline_managed: 1, last_usage: null,
    source_updated_at: null, updated_at: new Date().toISOString(), ...overrides,
  };
}

describe('planConsolidation', () => {
  it('merges exact claims and preserves conflicts', () => {
    const operations = planConsolidation({
      rootUserId: ROOT,
      candidates: [candidate({ claim: '准备通信原理期末（2026 春季）' })],
      existingFacts: { [ROOT]: [fact({ content: '准备通信原理期末' })], [`${ROOT}-sess-session-1`]: [] },
      decisions: [], now: new Date(),
    });
    expect(operations).toEqual([expect.objectContaining({
      action: 'merge', target_profile_id: ROOT, target_fact_ids: ['fact-1'], reason: 'exact_claim_merge',
    })]);
    const conflict = planConsolidation({
      rootUserId: ROOT, candidates: [candidate()],
      existingFacts: { [ROOT]: [fact({ status: 'conflicted', conflict_group_id: 'g1' })], [`${ROOT}-sess-session-1`]: [] },
      decisions: [], now: new Date(),
    });
    expect(conflict[0]).toMatchObject({ action: 'conflict', conflict_group_id: 'g1' });
  });

  it('deprecates on explicit denial and downgrades weak replacements', () => {
    const root = ROOT;
    expect(planConsolidation({
      rootUserId: root,
      candidates: [candidate({ scope: 'global', claim: '不要再按中文讲解了', fact_type: 'language_preference' })],
      existingFacts: { [root]: [fact({ id: 'lang-1', fact_type: 'language_preference', content: '使用中文讲解', slot_key: 'language.preference' })], [`${root}-sess-session-1`]: [] },
      decisions: [], now: new Date(),
    })[0]).toMatchObject({ action: 'deprecate', target_fact_ids: ['lang-1'], reason: 'explicit_user_denial' });

    const existing = { [root]: [fact({ id: 'fact-1', content: '旧目标' })], [`${root}-sess-session-1`]: [] };
    expect(planConsolidation({
      rootUserId: root, candidates: [candidate({ claim: '新目标' })], existingFacts: existing,
      decisions: [{ candidate_id: 'session-1-candidate-1', action: 'replace', target_fact_ids: ['fact-1'], reason: 'r', confidence: 0.5, conflict_group_id: null }],
      now: new Date(),
    })[0]).toMatchObject({ action: 'conflict', target_fact_ids: ['fact-1'] });
    expect(planConsolidation({
      rootUserId: root, candidates: [candidate({ claim: '新目标' })], existingFacts: existing,
      decisions: [{ candidate_id: 'session-1-candidate-1', action: 'merge', target_fact_ids: [], reason: 'r', confidence: 0.9, conflict_group_id: null }],
      now: new Date(),
    })[0]).toMatchObject({ action: 'add' });
  });

  it('archives at 365 days and decays at 180 days, exempting agent slot rows', () => {
    const now = new Date('2026-11-24T00:00:00Z');
    const day = 86_400_000;
    const iso = (offset: number): string => new Date(now.getTime() - offset * day).toISOString();
    const operations = planConsolidation({
      rootUserId: ROOT, candidates: [],
      existingFacts: {
        [ROOT]: [
          fact({ id: 'old', last_usage: iso(400) }),
          fact({ id: 'warm', last_usage: iso(200) }),
          fact({ id: 'agent', last_usage: iso(400), memory_pipeline_managed: 0 }),
          fact({ id: 'legacy', last_usage: iso(400), slot_key: null, memory_pipeline_managed: 0 }),
        ],
      },
      decisions: [], now, decayDays: 180, archiveDays: 365,
    });
    expect(operations.map(operation => [operation.target_fact_ids[0], operation.action])).toEqual([
      ['old', 'archive'], ['warm', 'decay'], ['legacy', 'archive'],
    ]);
  });
});

describe('slot writes', () => {
  it('reinforces synonyms and replaces with a superseded chain, keeping one active row', () => {
    const first = upsertProfileFact(server.db, {
      userId: ROOT, factType: 'language_preference', content: '使用中文（简体）进行教学和交流',
      confidence: 0.7, sourceMemoryOutputIds: ['o1'], activeSourceMemoryOutputIds: ['o1'],
    });
    expect(first.slot_key).toBe('language.preference');
    expect(first.memory_pipeline_managed).toBe(1);

    const reinforced = upsertProfileFact(server.db, {
      userId: ROOT, factType: 'language_preference', content: '使用中文进行教学和交流',
      confidence: 0.7, sourceMemoryOutputIds: ['o2'], activeSourceMemoryOutputIds: ['o2'],
    });
    expect(reinforced.id).toBe(first.id);
    expect(reinforced._slot_outcome).toBe('reinforced');
    expect(reinforced.confidence).toBeGreaterThan(first.confidence);
    expect(reinforced.source_memory_output_ids).toEqual(['o1', 'o2']);

    const replaced = upsertProfileFact(server.db, {
      userId: ROOT, factType: 'language_preference', content: '请用英文讲解',
      confidence: 0.8, sourceMemoryOutputIds: ['o3'], activeSourceMemoryOutputIds: ['o3'],
    });
    expect(replaced.id).toBe(first.id);
    expect(replaced._slot_outcome).toBe('replaced');
    expect(replaced.content).toBe('请用英文讲解');
    expect(replaced.source_memory_output_ids).toEqual(['o1', 'o2', 'o3']);
    expect(replaced.active_source_memory_output_ids).toEqual(['o3']);
    expect((replaced.structured_payload['superseded'] as Array<Record<string, unknown>>)[0])
      .toMatchObject({ content: '使用中文（简体）进行教学和交流', reason: 'slot_replaced' });

    const again = upsertProfileFact(server.db, {
      userId: ROOT, factType: 'language_preference', content: '全程使用英语回答',
      confidence: 0.8, sourceMemoryOutputIds: ['o4'], activeSourceMemoryOutputIds: ['o4'],
    });
    expect((again.structured_payload['superseded'] as unknown[]).length).toBeLessThanOrEqual(3);
    expect(server.db.get<{ count: number }>(
      "SELECT COUNT(*) AS count FROM profile_facts WHERE user_id = ? AND slot_key = 'language.preference' AND status = 'active'",
      [ROOT])?.count).toBe(1);
  });

  it('leaves session namespaces out of slot state', () => {
    const row = upsertProfileFact(server.db, {
      userId: profileSessionId(1, 's1'), factType: 'learning_goal', content: '本次会话要看完第五章', confidence: 0.6,
    });
    expect(row.slot_key).toBeNull();
  });
});

describe('summary index', () => {
  it('orders root first, then slot/effective confidence and renders fixed lines', () => {
    const sessionNs = profileSessionId(1, 's5');
    upsertProfileFact(server.db, { userId: ROOT, factType: 'language_preference', content: '使用中文讲解', confidence: 0.9, sourceMemoryOutputIds: ['o1'] });
    upsertProfileFact(server.db, { userId: ROOT, factType: 'course_context', content: '正在学通信原理', confidence: 0.99, sourceMemoryOutputIds: ['o1'] });
    upsertProfileFact(server.db, { userId: sessionNs, factType: 'learning_goal', content: '本次只看第五章', confidence: 0.99, sourceMemoryOutputIds: ['o1'] });
    const summary = refreshMemorySummary(server.db, ROOT, 600);
    const index = summary?.summary_index_json ?? [];
    expect(index.map(entry => entry.fact_type)).toEqual(['language_preference', 'course_context', 'learning_goal']);
    expect(index[0]).toMatchObject({ profile_user_id: ROOT, slot_key: 'language.preference', slot_label: '语言偏好' });
    expect(index[2]?.profile_user_id).toBe(sessionNs);
    expect(summary?.summary_text.split('\n')).toEqual([
      '# User profile memory index',
      '- [global/language_preference] 使用中文讲解',
      '- [global/course_context] 正在学通信原理',
      `- [${sessionNs}/learning_goal] 本次只看第五章`,
    ]);
  });

  it('omits slots below 0.25 effective confidence', () => {
    const created = upsertProfileFact(server.db, {
      userId: ROOT, factType: 'response_style', content: '先给结论', confidence: 0.3, sourceMemoryOutputIds: ['o1'],
    });
    server.db.run('UPDATE profile_facts SET updated_at = ? WHERE id = ?', [
      new Date(Date.now() - 5 * 365 * 86_400_000).toISOString(), created.id,
    ]);
    expect(refreshMemorySummary(server.db, ROOT, 600)?.summary_index_json ?? []).toEqual([]);
  });
});

describe('memory chunks', () => {
  it('deduplicates identical summaries', () => {
    const first = saveMemoryChunk(server.db, ROOT, { summary: '第五章重点是抽样定理', tags: ['通信原理'] });
    if ('skipped' in first) throw new Error('unexpected skip');
    expect(first.outcome).toBe('created');
    const second = saveMemoryChunk(server.db, ROOT, { summary: ' 第五章重点是抽样定理 ', tags: ['抽样'] });
    if ('skipped' in second) throw new Error('unexpected skip');
    expect(second.outcome).toBe('updated');
    expect(second.id).toBe(first.id);
    expect(second.tags).toEqual(['通信原理', '抽样']);
    expect(server.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM memory_chunks')?.count).toBe(1);
  });
});

describe('boundedSummary', () => {
  it('drops lines over budget and falls back to a candidate index', () => {
    const [text, tokens] = boundedSummary('', [{ scope: 'global', fact_type: 'learning_goal', claim: '准备期末' }], 600);
    expect(text).toBe('# 用户学习画像索引\n- [global/learning_goal] 准备期末');
    expect(tokens).toBeGreaterThan(0);
    const long = ['# 索引', ...Array.from({ length: 300 }, (_unused, index) => `- 第 ${index} 条很长的记忆内容`)].join('\n');
    const [bounded, boundedTokens] = boundedSummary(long, [], 40);
    expect(boundedTokens).toBeLessThanOrEqual(40);
    expect(bounded.length).toBeLessThan(long.length);
  });
});

describe('catalog prototype guards', () => {
  it('rejects prototype fact types', () => {
    expect(slotKeyForFact('constructor')).toBeNull();
    expect(slotKeyForFact('toString')).toBeNull();
    const source = { source_session_id: 's', evidence_ids: ['chat_message:1'], course_profile_id: null } as unknown as SessionLearningSource;
    const output = normalizeStageOneOutput(JSON.stringify({
      session_summary: '', source_outcome: 'success',
      candidates: [
        { scope: 'global', fact_type: 'constructor', claim: '伪造类型', sensitivity: 'low', source_event_ids: ['chat_message:1'],
          structured_payload: {}, confidence: 0.8, source_session_id: 's', valid_until: null },
        { scope: 'global', fact_type: 'learning_goal', claim: '准备期末', sensitivity: 'low', source_event_ids: ['chat_message:1'],
          structured_payload: {}, confidence: 0.8, source_session_id: 's', valid_until: null },
      ],
    }), source);
    expect(output.candidates.map(item => item.fact_type)).toEqual(['learning_goal']);
    for (const factType of ['constructor', 'toString', '__proto__']) {
      expect(rememberProfileFact(server.db, ROOT, { factType, content: '伪造类型内容' }))
        .toMatchObject({ skipped: true, reason: 'fact_type_not_agent_writable' });
    }
    expect(server.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM profile_facts')?.count).toBe(0);
  });
});

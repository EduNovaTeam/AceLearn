// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  normalizeConsolidationOutput, normalizeStageOneOutput, planConsolidation,
} from '@/server/memory/consolidation';
import { LOCAL_ROOT_NAMESPACE as rootUserId } from '@/server/memory/namespaces';
import type { SessionLearningSource } from '@/server/memory/phase1';

const source: SessionLearningSource = {
  source_session_id: 'a', user_id: rootUserId, course_profile_id: null,
  session: { id: 'a', title: '课件', module: null, is_active: true, started_at: '', ended_at: '' },
  source_cursor: 1, source_updated_at: '2026-11-01T00:00:00Z',
  evidence: [{ kind: 'chat_message', source_id: 'chat_message:1', text: '请用中文讲解' }],
  evidence_ids: ['chat_message:1'], source_fingerprint: 'fingerprint-a', input_watermark: 'watermark-a',
};
const empty = { source_outcome: 'success', session_summary: '', candidates: [] };
const candidate = {
  scope: 'global', fact_type: 'language_preference', claim: '请用中文讲解',
  structured_payload: { language: 'zh' }, confidence: 0, sensitivity: 'low',
  source_event_ids: source.evidence_ids, source_session_id: 'a', valid_until: null,
};

describe('Phase-1 extraction response contract', () => {
  it.each([
    {}, { ...empty, source_outcome: 'fail' }, { ...empty, source_outcome: 'invalid' },
    { ...empty, candidates: null }, { ...empty, session_summary: {} },
    { ...empty, candidates: [{}] }, { ...empty, candidates: [{ ...candidate, confidence: '0' }] },
    { ...empty, candidates: [{ ...candidate, source_session_id: 'b' }] },
    { ...empty, candidates: [{ ...candidate, source_event_ids: ['chat_message:2'] }] },
  ])('rejects an invalid response instead of withdrawing prior evidence: %#', response => {
    expect(() => normalizeStageOneOutput(JSON.stringify(response), source)).toThrow(/Phase-1/);
  });

  it('accepts intentional emptiness and keeps valid candidates in their original positions', () => {
    expect(normalizeStageOneOutput(JSON.stringify(empty), source)).toEqual(empty);
    const parsed = normalizeStageOneOutput({ ...empty, candidates: [{ ...candidate, source_session_id: 'b' }, candidate] }, source);
    expect(parsed.candidates).toEqual([{ ...candidate, candidate_id: 'session-a-candidate-2', course_profile_id: null }]);
  });
});

const first = { ...candidate, candidate_id: 'c1' };
const second = { ...candidate, candidate_id: 'c2', claim: '请用英文讲解' };
const decision = {
  candidate_id: 'c1', action: 'merge', target_fact_ids: ['f'], reason: '同一偏好',
  confidence: 0.9, conflict_group_id: null,
};
const fact = {
  id: 'f', slot_key: 'language.preference', status: 'active', content: first.claim,
  fact_type: first.fact_type, memory_pipeline_managed: 1, user_disabled: 0,
};
const context = { rootUserId, existingFacts: { [rootUserId]: [fact], [`${rootUserId}-sess-a`]: [{ id: 'other' }] } };

describe('Phase-2 consolidation response contract', () => {
  it.each([
    {}, { decisions: [decision] }, { memory_summary: '', decisions: [] },
    { memory_summary: '', decisions: [{ candidate_id: 'c1', action: 'skip' }] },
    { memory_summary: '', decisions: [{ ...decision, action: 'unknown' }] },
    { memory_summary: '', decisions: [{ ...decision, candidate_id: 'unknown' }] },
    { memory_summary: '', decisions: [{ ...decision, confidence: null }] },
    { memory_summary: '', decisions: [{ ...decision, target_fact_ids: [] }] },
    { memory_summary: '', decisions: [{ ...decision, target_fact_ids: ['other'] }] },
  ])('rejects incomplete or out-of-scope decisions: %#', response => {
    expect(() => normalizeConsolidationOutput(JSON.stringify(response), [first], context)).toThrow(/Phase-2/);
  });

  it('requires exactly one decision per candidate, including skipped candidates', () => {
    const duplicate = { decisions: [decision, decision], memory_summary: '' };
    expect(() => normalizeConsolidationOutput(duplicate, [first, second], context)).toThrow(/Phase-2/);
    const skip = { ...decision, action: 'skip', candidate_id: 'c2', target_fact_ids: [], confidence: 0 };
    const valid = { decisions: [decision, skip], memory_summary: '' };
    expect(normalizeConsolidationOutput(valid, [first, second], context)).toEqual(valid);
    expect(normalizeConsolidationOutput({ decisions: [], memory_summary: '' }, [], context).decisions).toEqual([]);
  });
});

describe('automatic consolidation of existing preferences', () => {
  it.each([
    { ...fact, user_disabled: 1, status: 'outdated' },
    { ...fact, memory_pipeline_managed: 0, content: '改用日语讲解' },
  ])('cannot re-create or replace a protected slot: %#', protectedFact => {
    const operations = planConsolidation({
      rootUserId, existingFacts: { [rootUserId]: [protectedFact] }, candidates: [first, second],
      decisions: [decision, { ...decision, candidate_id: 'c2', action: 'add', target_fact_ids: [] }],
    });
    expect(operations.map(item => item.action)).toEqual(['skip', 'skip']);
  });

  it('allows a retired source to change the new value only with more recent evidence', () => {
    const existing = { ...fact, content: second.claim, source_updated_at: '2026-11-02T00:00:00Z',
      source_memory_output_ids: ['a', 'b'], active_source_memory_output_ids: ['b'] };
    const plan = (sourceUpdatedAt: string) => planConsolidation({
      rootUserId, existingFacts: { [rootUserId]: [existing] },
      candidates: [{ ...first, source_memory_output_ids: ['a'], source_updated_at: sourceUpdatedAt }],
      decisions: [{ ...decision, action: 'replace' }],
    });
    expect(plan('2026-11-01T00:00:00Z')[0]?.action).toBe('skip');
    expect(plan('2026-11-03T00:00:00Z')[0]?.action).toBe('replace');
  });

  it('prevents a stale exact merge from reversing a newer replacement in either order', () => {
    const replace = { ...decision, candidate_id: 'c2', action: 'replace' };
    for (const candidates of [[first, second], [second, first]]) {
      const operations = planConsolidation({ ...context, candidates, decisions: [decision, replace] });
      expect(operations.filter(item => item.action !== 'skip')).toEqual([
        expect.objectContaining({ action: 'replace', target_fact_ids: ['f'], candidate: second }),
      ]);
    }
  });
});

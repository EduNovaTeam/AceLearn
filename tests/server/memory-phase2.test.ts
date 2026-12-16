// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { profileUserId } from '@/server/memory/namespaces';
import { processProfileConsolidation } from '@/server/memory/phase2';
import { enqueuePhase2Job, listProfileFacts, recordInjectedMemoryUsage, upsertProfileFact, type FactRow } from '@/server/memory/repository';
import { enqueueIfSelectionChanged, listSessionMemoryJobs } from '@/server/memory/jobs';
import { deleteProfileFactEvidence, getProfileSlotEvidence, updateProfileSlot } from '@/server/memory/profile-admin';
import { createTestServer, type TestServer } from './helpers';

let server: TestServer;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-21T10:00:00Z'));
  vi.stubEnv('PROFILE_MEMORY_PHASE2_COOLDOWN_SECONDS', '3600');
  vi.stubEnv('PROFILE_MEMORY_PHASE2_BACKOFF_SECONDS', '30');
  server = createTestServer();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  server.cleanup();
});

const ROOT = profileUserId(1);
const OUTPUT_ID = 'output-1';

function seedOutput(index = 1, claim = '准备通信原理期末（2027 年 1 月）', confidence = 0.8): void {
  server.db.run(
    `INSERT INTO session_memory_outputs
      (id, user_id, source_session_id, source_cursor, source_fingerprint, source_updated_at,
       candidates_json, session_summary, source_outcome, outcome, generated_at)
     VALUES (?, ?, ?, 3, ?, '2026-11-20T10:00:00Z', ?, '用户准备通信原理期末。', 'success', 'succeeded', '2026-11-20T10:00:00Z')`,
    [`output-${index}`, ROOT, `session-${index}`, `fingerprint-${index}`, JSON.stringify([{
      candidate_id: `c${index}`, scope: 'global', fact_type: 'learning_goal',
      claim, structured_payload: { goal: claim },
      confidence, sensitivity: 'low', source_event_ids: [`chat_message:${index}`],
      source_session_id: `session-${index}`, valid_until: null, course_profile_id: null,
    }])],
  );
}

function completionWith(text: object) {
  return async () => ({ text: JSON.stringify(text), finishReason: 'stop' });
}

describe('processProfileConsolidation', () => {
  it('adds facts, freezes the baseline, rebuilds the summary and succeeds', async () => {
    seedOutput();
    const completion = completionWith({
      decisions: [{ candidate_id: 'c1', action: 'add', target_fact_ids: [], reason: '新的长期目标', confidence: 0.8, conflict_group_id: null }],
      memory_summary: '# 用户学习画像索引\n- [global/learning_goal] 准备通信原理期末',
    });
    const result = await processProfileConsolidation(server.db, ROOT, { completion });
    expect(result.outcome).toBe('succeeded');

    const fact = server.db.get<Record<string, unknown>>('SELECT * FROM profile_facts');
    expect(fact).toMatchObject({
      fact_type: 'learning_goal', content: '准备通信原理期末（2027 年 1 月）',
      slot_key: 'goal.learning', memory_pipeline_managed: 1, status: 'active', injectable: 1,
    });
    expect(JSON.parse(String(fact?.['source_memory_output_ids']))).toEqual([OUTPUT_ID]);
    expect(JSON.parse(String(fact?.['active_source_memory_output_ids']))).toEqual([OUTPUT_ID]);

    const run = server.db.get<Record<string, unknown>>('SELECT * FROM consolidation_runs');
    expect(run).toMatchObject({ status: 'succeeded' });
    expect((JSON.parse(String(run?.['selection_diff'])) as { added: unknown[] }).added)
      .toEqual([expect.objectContaining({ id: OUTPUT_ID })]);

    const snapshot = server.db.get<Record<string, unknown>>('SELECT * FROM selection_snapshots');
    expect(snapshot?.['committed_at']).toBeTruthy();
    expect(snapshot?.['is_successful_baseline']).toBe(1);

    const summary = server.db.get<Record<string, unknown>>('SELECT * FROM memory_summaries');
    expect(String(summary?.['summary_text'])).toContain('准备通信原理期末');
    expect((JSON.parse(String(summary?.['summary_index_json'])) as Array<Record<string, unknown>>)[0])
      .toMatchObject({ fact_type: 'learning_goal', profile_user_id: ROOT, slot_key: 'goal.learning' });

    const output = server.db.get<Record<string, unknown>>('SELECT * FROM session_memory_outputs WHERE id = ?', [OUTPUT_ID]);
    expect(output).toMatchObject({ selected_for_phase2: 1, selected_source_fingerprint: 'fingerprint-1' });

    const job = server.db.get<Record<string, unknown>>("SELECT * FROM memory_jobs WHERE kind = 'phase2'");
    expect(job).toMatchObject({ status: 'succeeded', last_outcome: 'succeeded' });
    expect(job?.['last_success_watermark']).toBe(run?.['completion_watermark']);
  });

  it('uses the unchanged branch without another model call when input matches the baseline', async () => {
    seedOutput();
    let calls = 0;
    const completion = async () => {
      calls += 1;
      return {
        text: JSON.stringify({
          decisions: [{ candidate_id: 'c1', action: 'add', target_fact_ids: [], reason: '目标', confidence: 0.8, conflict_group_id: null }],
          memory_summary: '# 用户学习画像索引\n- [global/learning_goal] 准备通信原理期末',
        }), finishReason: 'stop',
      };
    };
    const first = await processProfileConsolidation(server.db, ROOT, { completion });
    expect(first.outcome).toBe('succeeded');
    enqueuePhase2Job(server.db, ROOT, 'test-unchanged');
    vi.setSystemTime(Date.now() + 3_600_000);
    const second = await processProfileConsolidation(server.db, ROOT, { completion });
    expect(second.outcome).toBe('up_to_date');
    expect(calls).toBe(1);

    const runs = server.db.all<Record<string, unknown>>('SELECT * FROM consolidation_runs');
    expect(runs).toHaveLength(2);
    expect(runs.every(row => row['status'] === 'succeeded')).toBe(true);
    expect((JSON.parse(String(runs.find(row => row['id'] === first.run_id)?.['selection_diff'])) as { added: unknown[] }).added).toHaveLength(1);
    expect(JSON.parse(String(runs.find(row => row['id'] === second.run_id)?.['selection_diff'])))
      .toEqual({ added: [], modified: [], removed: [] });
    expect(server.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM selection_snapshots WHERE is_successful_baseline = 1')?.count).toBe(2);
  });

  function decision(index: number, action: string, target?: string) {
    return { candidate_id: `c${index}`, action, target_fact_ids: target ? [target] : [], reason: '目标', confidence: 0.9, conflict_group_id: null };
  }

  it('keeps the cooldown after a successful run even when more work arrives during the call', async () => {
    seedOutput();
    const first = await processProfileConsolidation(server.db, ROOT, { completion: async () => {
      seedOutput(2, '准备英语考试');
      enqueuePhase2Job(server.db, ROOT, 'new');
      return completionWith({ decisions: [decision(1, 'add')], memory_summary: '' })();
    } });
    expect(first).toMatchObject({ outcome: 'succeeded', pending_newer_input: true });
    const completion = vi.fn(completionWith({ decisions: [decision(1, 'skip'), decision(2, 'skip')], memory_summary: '' }));
    vi.setSystemTime(Date.now() + 3_599_000);
    expect(await processProfileConsolidation(server.db, ROOT, { completion })).toMatchObject({ reason: 'cooldown' });
    expect(completion).not.toHaveBeenCalled();
    expect(listSessionMemoryJobs(server.db, ROOT)[0].status).toBe('pending');
    vi.setSystemTime(Date.now() + 1000);
    expect((await processProfileConsolidation(server.db, ROOT, { completion })).outcome).toBe('succeeded');
    expect(completion).toHaveBeenCalledTimes(1);
  });

  it('exhausts precisely three attempts, ignores same-selection usage, and retries a changed selection', async () => {
    seedOutput();
    const completion = vi.fn(completionWith({ decisions: [], memory_summary: '' }));
    for (const remaining of [2, 1, 0]) {
      expect(await processProfileConsolidation(server.db, ROOT, { completion })).toMatchObject({
        outcome: 'failed', retry_remaining: remaining, job_status: remaining ? 'backoff' : 'exhausted',
      });
      recordInjectedMemoryUsage(server.db, { factRefs: [], sourceOutputIds: [OUTPUT_ID] });
      enqueueIfSelectionChanged(server.db, ROOT);
      expect((await processProfileConsolidation(server.db, ROOT, { completion })).outcome).toBe(remaining ? 'backoff' : 'exhausted');
      vi.setSystemTime(Date.now() + 30_000);
    }
    expect(enqueueIfSelectionChanged(server.db, ROOT).outcome).toBe('exhausted');
    expect((await processProfileConsolidation(server.db, ROOT, { completion })).outcome).toBe('exhausted');
    expect(completion).toHaveBeenCalledTimes(3);
    expect(server.db.get('SELECT 1 FROM selection_snapshots WHERE is_successful_baseline = 1')).toBeUndefined();
    server.db.run("UPDATE session_memory_outputs SET source_fingerprint = 'updated'");
    expect(enqueueIfSelectionChanged(server.db, ROOT).outcome).toBe('enqueued');
    expect(await processProfileConsolidation(server.db, ROOT, { completion })).toMatchObject({ retry_remaining: 2 });
    expect(completion).toHaveBeenCalledTimes(4);
  });

  it('does not charge the new selection for an in-flight failure or commit a malformed response over the baseline', async () => {
    seedOutput();
    const first = await processProfileConsolidation(server.db, ROOT, {
      completion: completionWith({ decisions: [decision(1, 'add')], memory_summary: '' }),
    });
    const before = listProfileFacts(server.db, ROOT);
    vi.setSystemTime(Date.now() + 3_600_000);
    server.db.run("UPDATE session_memory_outputs SET source_fingerprint = 'v2'");
    enqueuePhase2Job(server.db, ROOT);
    const failed = await processProfileConsolidation(server.db, ROOT, { completion: async () => {
      server.db.run("UPDATE session_memory_outputs SET source_fingerprint = 'v3'");
      enqueuePhase2Job(server.db, ROOT);
      return completionWith({})();
    } });
    expect(failed).toMatchObject({ outcome: 'failed', job_status: 'pending', retry_remaining: 3, pending_newer_input: true });
    expect(listProfileFacts(server.db, ROOT)).toEqual(before);
    expect(server.db.get('SELECT source_run_id FROM memory_summaries')).toMatchObject({ source_run_id: first.run_id });
    expect(server.db.all('SELECT run_id FROM selection_snapshots WHERE is_successful_baseline = 1')).toEqual([{ run_id: first.run_id }]);
    expect(await processProfileConsolidation(server.db, ROOT, { completion: completionWith({}) }))
      .toMatchObject({ job_status: 'backoff', retry_remaining: 2 });
  });

  it('does not restore an explicitly disabled claim when it is submitted again', async () => {
    seedOutput();
    await processProfileConsolidation(server.db, ROOT, { completion: completionWith({ decisions: [decision(1, 'add')], memory_summary: '' }) });
    const [fact] = listProfileFacts(server.db, ROOT);
    updateProfileSlot(server.db, ROOT, fact.id, { status: 'outdated' });
    seedOutput(2, fact.content);
    vi.setSystemTime(Date.now() + 3_600_000);
    enqueuePhase2Job(server.db, ROOT);
    const result = await processProfileConsolidation(server.db, ROOT, {
      completion: completionWith({ decisions: [decision(1, 'skip'), decision(2, 'add')], memory_summary: '' }),
    });
    expect(result.outcome).toBe('succeeded');
    expect(listProfileFacts(server.db, ROOT)).toMatchObject([{ id: fact.id, status: 'outdated', user_disabled: 1, injectable: 0 }]);
    expect(result.summary?.summary_text).not.toContain(fact.content);
  });

  it.each(['modified', 'removed'])('withdraws %s support while disabled without restoring or changing the claim', async change => {
    seedOutput();
    await processProfileConsolidation(server.db, ROOT, {
      completion: completionWith({ decisions: [decision(1, 'add')], memory_summary: '' }),
    });
    const [fact] = listProfileFacts(server.db, ROOT);
    updateProfileSlot(server.db, ROOT, fact.id, { status: 'outdated' });
    if (change === 'modified') {
      server.db.run(`UPDATE session_memory_outputs SET source_fingerprint = 'changed', session_summary = '新的课程目标',
        candidates_json = json_set(candidates_json, '$[0].claim', '新的课程目标') WHERE id = ?`, [OUTPUT_ID]);
    } else {
      server.db.run('DELETE FROM session_memory_outputs WHERE id = ?', [OUTPUT_ID]);
    }
    vi.setSystemTime(Date.now() + 3_600_000);
    enqueueIfSelectionChanged(server.db, ROOT);
    const result = await processProfileConsolidation(server.db, ROOT, {
      completion: completionWith({ decisions: change === 'modified' ? [decision(1, 'replace', fact.id)] : [], memory_summary: '' }),
    });
    expect(result.outcome).toBe('succeeded');
    expect(listProfileFacts(server.db, ROOT)).toMatchObject([{
      id: fact.id, content: fact.content, status: 'outdated', user_disabled: 1, injectable: 0,
      source_memory_output_ids: [OUTPUT_ID], active_source_memory_output_ids: [],
    }]);
    expect(getProfileSlotEvidence(server.db, ROOT, fact.id).evidence.filter(entry => entry.kind === 'memory_output')).toEqual([]);
    expect(updateProfileSlot(server.db, ROOT, fact.id, { status: 'active' })).toMatchObject({
      status: 'active', user_disabled: 0, injectable: 1, memory_pipeline_managed: 0, content: fact.content,
    });
  });

  it('keeps the remaining valid support when restoring a disabled claim', async () => {
    seedOutput();
    seedOutput(2);
    await processProfileConsolidation(server.db, ROOT, {
      completion: completionWith({ decisions: [decision(1, 'add'), decision(2, 'add')], memory_summary: '' }),
    });
    const [fact] = listProfileFacts(server.db, ROOT);
    expect(fact.active_source_memory_output_ids).toEqual([OUTPUT_ID, 'output-2']);
    updateProfileSlot(server.db, ROOT, fact.id, { status: 'outdated' });
    server.db.run('DELETE FROM session_memory_outputs WHERE id = ?', [OUTPUT_ID]);
    vi.setSystemTime(Date.now() + 3_600_000);
    enqueueIfSelectionChanged(server.db, ROOT);
    const result = await processProfileConsolidation(server.db, ROOT, {
      completion: completionWith({ decisions: [decision(2, 'skip')], memory_summary: '' }),
    });
    expect(result.outcome).toBe('succeeded');
    expect(updateProfileSlot(server.db, ROOT, fact.id, { status: 'active' })).toMatchObject({
      status: 'active', memory_pipeline_managed: 1, active_source_memory_output_ids: ['output-2'],
    });
  });

  it.each([{ value: '改为准备英语考试' }, { status: 'outdated' }, { confidenceDelta: -0.2 }, { status: 'deleted' }])(
    'does not overwrite a same-second manual change made during inference: %j', async changes => {
      const fact = upsertProfileFact(server.db, {
        userId: ROOT, factType: 'learning_goal', content: '准备通信原理期末（2027 年 1 月）', confidence: 0.8,
        sourceMemoryOutputIds: ['old'],
      });
      seedOutput();
      let edited: FactRow[] | undefined;
      const result = await processProfileConsolidation(server.db, ROOT, { completion: async () => {
        updateProfileSlot(server.db, ROOT, fact.id, changes);
        edited = listProfileFacts(server.db, ROOT, true);
        return completionWith({ decisions: [decision(1, 'merge', fact.id)], memory_summary: '' })();
      } });
      expect(result.outcome).toBe('succeeded');
      expect(listProfileFacts(server.db, ROOT, true)).toEqual(edited);
    },
  );

  it('keeps support for a semantic paraphrase from the same updated source', async () => {
    seedOutput(1, '回答尽量简短');
    server.db.run(`UPDATE session_memory_outputs SET candidates_json = json_set(candidates_json,
      '$[0].fact_type', 'response_style', '$[0].structured_payload', json('{}'))`);
    await processProfileConsolidation(server.db, ROOT, {
      completion: completionWith({ decisions: [decision(1, 'add')], memory_summary: '' }),
    });
    const [fact] = listProfileFacts(server.db, ROOT);
    server.db.run(`UPDATE session_memory_outputs SET source_fingerprint = 'v2',
      candidates_json = json_set(candidates_json, '$[0].claim', '言简意赅')`);
    vi.setSystemTime(Date.now() + 3_600_000);
    enqueueIfSelectionChanged(server.db, ROOT);
    const result = await processProfileConsolidation(server.db, ROOT, {
      completion: completionWith({ decisions: [decision(1, 'merge', fact.id)], memory_summary: '' }),
    });
    expect(result.outcome).toBe('succeeded');
    expect(listProfileFacts(server.db, ROOT)).toMatchObject([{
      id: fact.id, content: '言简意赅', status: 'active', injectable: 1, active_source_memory_output_ids: [OUTPUT_ID],
    }]);
    expect(result.summary?.summary_text).toContain('言简意赅');
  });

  it('rejects a stale merge if an earlier add in the same batch has already replaced its target', async () => {
    seedOutput(1, '预习微积分');
    await processProfileConsolidation(server.db, ROOT, {
      completion: completionWith({ decisions: [decision(1, 'add')], memory_summary: '' }),
    });
    const [fact] = listProfileFacts(server.db, ROOT);
    seedOutput(2, '练习英文写作');
    seedOutput(3, '预习微积分');
    vi.setSystemTime(Date.now() + 3_600_000);
    enqueueIfSelectionChanged(server.db, ROOT);
    const result = await processProfileConsolidation(server.db, ROOT, {
      completion: completionWith({
        decisions: [decision(1, 'skip'), decision(2, 'add'), decision(3, 'merge', fact.id)], memory_summary: '',
      }),
    });
    expect(result.outcome).toBe('succeeded');
    expect(listProfileFacts(server.db, ROOT)).toMatchObject([{
      id: fact.id, content: '练习英文写作', status: 'active', active_source_memory_output_ids: ['output-2'],
    }]);
  });

  it('keeps explicit event unlinks through a requeued merge without losing other evidence', async () => {
    seedOutput();
    await processProfileConsolidation(server.db, ROOT, {
      completion: completionWith({ decisions: [decision(1, 'add')], memory_summary: '' }),
    });
    const [fact] = listProfileFacts(server.db, ROOT);
    server.db.run(`UPDATE session_memory_outputs SET source_fingerprint = 'v2', candidates_json = json_set(candidates_json,
      '$[0].source_event_ids', json('["chat_message:1","chat_message:2"]'))`);
    vi.setSystemTime(Date.now() + 3_600_000);
    enqueueIfSelectionChanged(server.db, ROOT);
    const completion = completionWith({ decisions: [decision(1, 'merge', fact.id)], memory_summary: '' });
    const interrupted = await processProfileConsolidation(server.db, ROOT, { completion: async () => {
      const version = getProfileSlotEvidence(server.db, ROOT, fact.id).evidence_version;
      deleteProfileFactEvidence(server.db, ROOT, fact.id, 'event:chat_message:1', version);
      return completion();
    } });
    expect(interrupted).toMatchObject({ outcome: 'paused', reason: 'profile_changed' });
    expect((await processProfileConsolidation(server.db, ROOT, { completion })).outcome).toBe('succeeded');
    expect(listProfileFacts(server.db, ROOT)).toMatchObject([{
      id: fact.id, status: 'active', active_source_memory_output_ids: [OUTPUT_ID], source_event_ids: ['chat_message:2'],
    }]);
    // Removing the output itself also wins if the same version leaves and re-enters the selection.
    const version = getProfileSlotEvidence(server.db, ROOT, fact.id).evidence_version;
    deleteProfileFactEvidence(server.db, ROOT, fact.id, `memory_output:${OUTPUT_ID}`, version);
    for (const days of [0, 365]) {
      vi.setSystemTime(Date.now() + 3_600_000);
      enqueuePhase2Job(server.db, ROOT);
      const result = await processProfileConsolidation(server.db, ROOT, { retentionDays: days,
        completion: days ? completion : completionWith({ decisions: [], memory_summary: '' }) });
      expect(result.outcome).toBe('succeeded');
    }
    expect(listProfileFacts(server.db, ROOT)).toMatchObject([{
      id: fact.id, status: 'outdated', active_source_memory_output_ids: [], source_event_ids: ['chat_message:2'],
    }]);
    vi.setSystemTime(Date.now() + 3_600_000);
    server.db.run("UPDATE session_memory_outputs SET source_fingerprint = 'v3'");
    enqueueIfSelectionChanged(server.db, ROOT);
    expect((await processProfileConsolidation(server.db, ROOT, { completion })).outcome).toBe('succeeded');
    expect(listProfileFacts(server.db, ROOT)).toMatchObject([{
      id: fact.id, status: 'active', active_source_memory_output_ids: [OUTPUT_ID], source_event_ids: ['chat_message:1', 'chat_message:2'],
    }]);
  });

  it('rejects a goal merged into a language slot before withdrawing support or replacing the baseline', async () => {
    seedOutput(1, '请用中文讲解');
    server.db.run(`UPDATE session_memory_outputs SET candidates_json = json_set(candidates_json,
      '$[0].fact_type', 'language_preference', '$[0].structured_payload', json('{}'))`);
    const initial = await processProfileConsolidation(server.db, ROOT, {
      completion: completionWith({ decisions: [decision(1, 'add')], memory_summary: '' }),
    });
    const before = listProfileFacts(server.db, ROOT);
    server.db.run(`UPDATE session_memory_outputs SET source_fingerprint = 'v2', candidates_json = json_set(candidates_json,
      '$[0].fact_type', 'learning_goal', '$[0].claim', '准备考研')`);
    vi.setSystemTime(Date.now() + 3_600_000);
    enqueueIfSelectionChanged(server.db, ROOT);
    const result = await processProfileConsolidation(server.db, ROOT, {
      completion: completionWith({ decisions: [decision(1, 'merge', before[0].id)], memory_summary: '' }),
    });
    expect(result).toMatchObject({ outcome: 'failed', job_status: 'backoff' });
    expect(listProfileFacts(server.db, ROOT)).toEqual(before);
    expect(server.db.get('SELECT source_run_id FROM memory_summaries')).toEqual({ source_run_id: initial.run_id });
    expect(server.db.all('SELECT run_id FROM selection_snapshots WHERE is_successful_baseline = 1')).toEqual([{ run_id: initial.run_id }]);
  });

  it('requeues the entire selection on a confidence edit before withdrawing or committing any support', async () => {
    seedOutput();
    const initial = await processProfileConsolidation(server.db, ROOT, {
      completion: completionWith({ decisions: [decision(1, 'add')], memory_summary: '' }),
    });
    const [fact] = listProfileFacts(server.db, ROOT);
    server.db.run("UPDATE session_memory_outputs SET source_fingerprint = 'v2'");
    seedOutput(2, '简短回答');
    server.db.run(`UPDATE session_memory_outputs SET candidates_json = json_set(candidates_json,
      '$[0].fact_type', 'response_style', '$[0].structured_payload', json('{}')) WHERE id = 'output-2'`);
    vi.setSystemTime(Date.now() + 3_600_000);
    enqueueIfSelectionChanged(server.db, ROOT);
    const completion = completionWith({ decisions: [decision(1, 'merge', fact.id), decision(2, 'add')], memory_summary: '' });
    const interrupted = await processProfileConsolidation(server.db, ROOT, { completion: async () => {
      updateProfileSlot(server.db, ROOT, fact.id, { confidenceDelta: -0.2 });
      return completion();
    } });
    expect(interrupted).toMatchObject({ outcome: 'paused', reason: 'profile_changed' });
    expect(listSessionMemoryJobs(server.db, ROOT)[0]).toMatchObject({ status: 'pending', retry_remaining: 3, ownership_token: null });
    const edited = listProfileFacts(server.db, ROOT);
    expect(edited).toMatchObject([{ id: fact.id, status: 'active', injectable: 1, active_source_memory_output_ids: [OUTPUT_ID] }]);
    expect(edited[0].confidence).toBeCloseTo(0.6);
    expect(server.db.get('SELECT source_run_id FROM memory_summaries')).toMatchObject({ source_run_id: initial.run_id });
    expect(server.db.all('SELECT run_id FROM selection_snapshots WHERE is_successful_baseline = 1')).toEqual([{ run_id: initial.run_id }]);
    expect(server.db.get('SELECT status FROM consolidation_runs WHERE id = ?', [interrupted.run_id])).toMatchObject({ status: 'paused' });
    const retried = await processProfileConsolidation(server.db, ROOT, { completion });
    expect(retried.outcome).toBe('succeeded');
    const facts = listProfileFacts(server.db, ROOT);
    expect(facts.find(item => item.id === fact.id)).toMatchObject({
      status: 'active', injectable: 1, confidence: edited[0].confidence, active_source_memory_output_ids: [OUTPUT_ID],
    });
    expect(facts.find(item => item.fact_type === 'response_style')).toMatchObject({ content: '简短回答', status: 'active' });
    expect(server.db.get('SELECT source_run_id FROM memory_summaries')).toMatchObject({ source_run_id: retried.run_id });
  });

  it('keeps historical provenance but withdraws the new value when only the old source remains', async () => {
    seedOutput(1, '复习数学分析');
    await processProfileConsolidation(server.db, ROOT, { completion: completionWith({ decisions: [decision(1, 'add')], memory_summary: '' }) });
    const [first] = listProfileFacts(server.db, ROOT);
    seedOutput(2, '练习英文写作');
    vi.setSystemTime(Date.now() + 3_600_000);
    enqueuePhase2Job(server.db, ROOT);
    const second = await processProfileConsolidation(server.db, ROOT, { completion: completionWith({
      decisions: [decision(1, 'merge', first.id), decision(2, 'replace', first.id)], memory_summary: '',
    }) });
    expect(second.outcome).toBe('succeeded');
    expect(listProfileFacts(server.db, ROOT)).toMatchObject([{
      id: first.id, content: '练习英文写作', status: 'active', source_memory_output_ids: [OUTPUT_ID, 'output-2'],
      active_source_memory_output_ids: ['output-2'],
    }]);
    server.db.run("DELETE FROM session_memory_outputs WHERE id = 'output-2'");
    vi.setSystemTime(Date.now() + 3_600_000);
    enqueueIfSelectionChanged(server.db, ROOT);
    const third = await processProfileConsolidation(server.db, ROOT, {
      completion: completionWith({ decisions: [decision(1, 'merge', first.id)], memory_summary: '' }),
    });
    expect(third.outcome).toBe('succeeded');
    expect(listProfileFacts(server.db, ROOT)).toMatchObject([{
      id: first.id, content: '练习英文写作', status: 'outdated', injectable: 0, active_source_memory_output_ids: [],
    }]);
  });

  it('does not raise zero confidence to an injectable level', async () => {
    seedOutput(1, '零置信度的目标', 0);
    const result = await processProfileConsolidation(server.db, ROOT, {
      completion: completionWith({ decisions: [decision(1, 'add')], memory_summary: '' }),
    });
    expect(result.outcome).toBe('succeeded');
    expect(listProfileFacts(server.db, ROOT)).toMatchObject([{ confidence: 0 }]);
    expect(result.summary?.summary_text).not.toContain('零置信度的目标');
  });

  it('keeps a fresh retry allowance for changed input received while a retry was paused', async () => {
    seedOutput();
    const completion = completionWith({});
    expect(await processProfileConsolidation(server.db, ROOT, { completion })).toMatchObject({ retry_remaining: 2 });
    vi.setSystemTime(Date.now() + 30_000);
    const controller = new AbortController();
    const paused = await processProfileConsolidation(server.db, ROOT, {
      signal: controller.signal,
      completion: async () => {
        controller.abort();
        return completion();
      },
    });
    expect(paused.outcome).toBe('paused');
    expect(listSessionMemoryJobs(server.db, ROOT)[0]).toMatchObject({ status: 'pending', retry_remaining: 2 });
    seedOutput(2);
    enqueuePhase2Job(server.db, ROOT);
    expect(await processProfileConsolidation(server.db, ROOT, { completion })).toMatchObject({ retry_remaining: 2 });
  });

  it('archives only after 365 days; 200-day-old facts decay', async () => {
    const created = upsertProfileFact(server.db, {
      userId: ROOT, factType: 'learning_goal', content: '两百天没用的目标', confidence: 0.8,
      sourceMemoryOutputIds: ['output-x'],
    });
    const old = new Date(Date.now() - 200 * 86_400_000).toISOString();
    server.db.run('UPDATE profile_facts SET last_usage = ?, updated_at = ? WHERE id = ?', [old, old, created.id]);
    const result = await processProfileConsolidation(server.db, ROOT, {
      completion: async () => ({ text: JSON.stringify({ decisions: [], memory_summary: '' }), finishReason: 'stop' }),
    });
    expect(result.outcome).toBe('succeeded');
    const fact = server.db.get<{ status: string; confidence: number }>('SELECT status, confidence FROM profile_facts WHERE id = ?', [created.id]);
    expect(fact?.status).toBe('active');
    expect(fact?.confidence).toBeCloseTo(0.72, 5);
  });
});

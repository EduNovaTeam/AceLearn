// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { profileUserId } from '@/server/memory/namespaces';
import { processProfileConsolidation } from '@/server/memory/phase2';
import { enqueuePhase2Job } from '@/server/memory/repository';
import { upsertProfileFact } from '@/server/memory/repository';
import { createTestServer, type TestServer } from './helpers';

let server: TestServer;
beforeEach(() => { server = createTestServer(); });
afterEach(() => server.cleanup());

const ROOT = profileUserId(1);
const OUTPUT_ID = 'output-1';

function seedOutput(): void {
  server.db.run(
    `INSERT INTO session_memory_outputs
      (id, user_id, source_session_id, source_cursor, source_fingerprint, source_updated_at,
       candidates_json, session_summary, source_outcome, outcome, generated_at)
     VALUES (?, ?, 'session-1', 3, 'fingerprint-1', '2026-11-20T10:00:00Z', ?, '用户准备通信原理期末。', 'success', 'succeeded', '2026-11-20T10:00:00Z')`,
    [OUTPUT_ID, ROOT, JSON.stringify([{
      candidate_id: 'c1', scope: 'global', fact_type: 'learning_goal',
      claim: '准备通信原理期末（2027 年 1 月）', structured_payload: { goal: '通信原理期末' },
      confidence: 0.8, sensitivity: 'low', source_event_ids: ['chat_message:1'],
      source_session_id: 'session-1', valid_until: null, course_profile_id: null,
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

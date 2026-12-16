/** Phase-2：把会话候选收敛成长期画像（领取、采样、快照差分、模型、裁决、提交）。 */
import { envInt } from '@/server/config';
import type { Db } from '@/server/db';
import { MemoryModelUnavailableError, memoryPaused, runMemoryCompletion, type MemoryExecution } from './completion';
import {
  boundedSummary, collectCandidates, normalizeConsolidationOutput, planConsolidation,
  targetProfileId, type ConsolidationOutput,
} from './consolidation';
import { canonicalProfileUserId } from './namespaces';
import { CONSOLIDATION_INPUT, CONSOLIDATION_SYSTEM } from './prompts';
import {
  beginConsolidationRun, claimPhase2Job, commitConsolidation, completeUnchangedConsolidation,
  failConsolidation, heartbeatPhase2Job, pauseMemoryJob, selectPhase2Inputs,
} from './jobs';
import { getMemorySummary, listProfileFactNamespaces, listProfileFacts } from './repository';
import { canonicalJson, redactUntrustedText, renderPrompt } from './text';

export interface Phase2Result {
  outcome: string; reason?: string; job?: unknown; ownership_token?: string; run_id?: string;
  summary?: Record<string, unknown>; facts?: unknown[]; pending_newer_input?: boolean;
  job_status?: string; retry_remaining?: number;
}

export async function processProfileConsolidation(
  db: Db,
  profileUserIdValue: string,
  options: MemoryExecution & { workerId?: string; selectionLimit?: number; retentionDays?: number; summaryTokenBudget?: number },
): Promise<Phase2Result> {
  if (memoryPaused(options)) return { outcome: 'paused' };
  const selection = {
    limit: options.selectionLimit ?? envInt('PROFILE_MEMORY_PHASE2_INPUT_LIMIT', 32, 1, 500),
    retentionDays: options.retentionDays ?? envInt('PROFILE_MEMORY_RETENTION_DAYS', 365, 0, 3650),
  };
  const rootUserId = canonicalProfileUserId(profileUserIdValue);
  const workerId = options.workerId ?? `memory-phase2-${Math.random().toString(36).slice(2)}`;
  const leaseSeconds = envInt('PROFILE_MEMORY_PHASE2_LEASE_SECONDS', 300, 1, 3600);
  const claim = claimPhase2Job(db, {
    userId: rootUserId, workerId, leaseSeconds, selection,
    cooldownSeconds: envInt('PROFILE_MEMORY_PHASE2_COOLDOWN_SECONDS', 3600, 0, 86_400),
  });
  if (claim.outcome !== 'claimed' || !claim.ownership_token) return claim;
  const token = claim.ownership_token;
  let runId: string | null = null;
  const beatInterval = Math.max(250, Math.min(30_000, (leaseSeconds * 1000) / 3));
  const heartbeat = setInterval(() => { heartbeatPhase2Job(db, rootUserId, token, leaseSeconds); }, beatInterval);
  heartbeat.unref();
  try {
    const selected = selectPhase2Inputs(db, rootUserId, selection);
    const run = beginConsolidationRun(db, rootUserId, token, selected);
    if (run.outcome !== 'claimed' || !run.run_id) return run;
    runId = run.run_id;
    if (!run.changed) return completeUnchangedConsolidation(db, rootUserId, token, runId);

    const candidates = collectCandidates(selected);
    const targets = [...new Set([rootUserId, ...listProfileFactNamespaces(db, rootUserId),
      ...candidates.map(candidate => targetProfileId(rootUserId, candidate))])].sort();
    const existingFacts: Record<string, Array<Record<string, unknown>>> = {};
    for (const target of targets) existingFacts[target] = listProfileFacts(db, target).map(fact => fact as unknown as Record<string, unknown>);
    const selectionDiff = run.selection_diff ?? { added: [], modified: [], removed: [] };
    const diffChanged = Object.values(selectionDiff).some(value => Array.isArray(value) && value.length > 0);
    let parsed: ConsolidationOutput = { decisions: [], memory_summary: '' };
    if (candidates.length || selected.length || diffChanged) {
      const payload = {
        selected_session_outputs: selected, selection_diff: selectionDiff,
        baseline_run_id: run.baseline_run_id, candidates, existing_profile_facts: existingFacts,
        previous_memory_summary: getMemorySummary(db, rootUserId) ?? {},
      };
      const prompt = renderPrompt(CONSOLIDATION_INPUT, {
        consolidation_json: redactUntrustedText(canonicalJson(payload), 500_000),
      });
      const result = await runMemoryCompletion(options, 'memoryConsolidate', {
        system: CONSOLIDATION_SYSTEM, messages: [{ role: 'user', content: prompt }],
        maxOutputTokens: envInt('PROFILE_MEMORY_PHASE2_MAX_OUTPUT_TOKENS', 4096, 256, 32_768), json: true,
      });
      if (memoryPaused(options)) return pauseMemoryJob(db, 'phase2', rootUserId, rootUserId, token);
      parsed = normalizeConsolidationOutput(result.text, candidates, { rootUserId, existingFacts });
    }
    // 未变的来源只作上下文。重放旧候选会把已经被替换的槽值重新写回。
    const changedIds = new Set(selectionDiff.added.map(row => row['id']));
    for (const change of selectionDiff.modified) changedIds.add(change.after['id']);
    const operations = planConsolidation({
      rootUserId, candidates: candidates.filter(candidate => (candidate['source_memory_output_ids'] as string[]).some(id => changedIds.has(id))),
      existingFacts, decisions: parsed.decisions,
      decayDays: 180, archiveDays: 365,
    });
    const summaryBudget = options.summaryTokenBudget ?? envInt('PROFILE_MEMORY_SUMMARY_TOKEN_BUDGET', 600, 64, 20_000);
    const [summary, tokenCount] = boundedSummary(parsed.memory_summary,
      operations.filter(operation => ['add', 'merge', 'replace'].includes(operation.action)).map(operation => operation.candidate),
      summaryBudget);
    return commitConsolidation(db, {
      userId: rootUserId, ownershipToken: token, runId, operations, existingFacts,
      summaryText: summary, summaryTokenCount: tokenCount, summaryTokenBudget: summaryBudget,
    });
  } catch (error) {
    if (memoryPaused(options) || error instanceof MemoryModelUnavailableError) {
      return pauseMemoryJob(db, 'phase2', rootUserId, rootUserId, token);
    }
    return failConsolidation(db, rootUserId, token, runId, (error as Error).message,
      envInt('PROFILE_MEMORY_PHASE2_BACKOFF_SECONDS', 30, 1, 3600), selection);
  } finally {
    clearInterval(heartbeat);
  }
}

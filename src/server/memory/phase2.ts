/** Phase-2：把会话候选收敛成长期画像（领取、采样、快照差分、模型、裁决、提交）。 */
import { envInt } from '@/server/config';
import type { Db } from '@/server/db';
import type { MemoryCompletion } from './completion';
import {
  boundedSummary, collectCandidates, normalizeConsolidationOutput, planConsolidation,
  targetProfileId, type ConsolidationOutput,
} from './consolidation';
import { canonicalProfileUserId } from './namespaces';
import { CONSOLIDATION_INPUT, CONSOLIDATION_SYSTEM } from './prompts';
import {
  beginConsolidationRun, claimPhase2Job, commitConsolidation, completeUnchangedConsolidation,
  failConsolidation, heartbeatPhase2Job, selectPhase2Inputs,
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
  options: { workerId?: string; selectionLimit?: number; retentionDays?: number; summaryTokenBudget?: number; completion: MemoryCompletion },
): Promise<Phase2Result> {
  const rootUserId = canonicalProfileUserId(profileUserIdValue);
  const workerId = options.workerId ?? `memory-phase2-${Math.random().toString(36).slice(2)}`;
  const leaseSeconds = envInt('PROFILE_MEMORY_PHASE2_LEASE_SECONDS', 300, 1, 3600);
  const claim = claimPhase2Job(db, {
    userId: rootUserId, workerId, leaseSeconds,
    cooldownSeconds: envInt('PROFILE_MEMORY_PHASE2_COOLDOWN_SECONDS', 3600, 0, 86_400),
  });
  if (claim.outcome !== 'claimed' || !claim.ownership_token) return claim;
  const token = claim.ownership_token;
  let runId: string | null = null;
  const beatInterval = Math.max(250, Math.min(30_000, (leaseSeconds * 1000) / 3));
  const heartbeat = setInterval(() => { heartbeatPhase2Job(db, rootUserId, token, leaseSeconds); }, beatInterval);
  heartbeat.unref();
  try {
    const selected = selectPhase2Inputs(db, rootUserId, {
      limit: options.selectionLimit ?? envInt('PROFILE_MEMORY_PHASE2_INPUT_LIMIT', 32, 1, 500),
      retentionDays: options.retentionDays ?? envInt('PROFILE_MEMORY_RETENTION_DAYS', 365, 0, 3650),
    });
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
      const result = await options.completion('memoryConsolidate', {
        system: CONSOLIDATION_SYSTEM, messages: [{ role: 'user', content: prompt }],
        maxOutputTokens: envInt('PROFILE_MEMORY_PHASE2_MAX_OUTPUT_TOKENS', 4096, 256, 32_768), json: true,
      });
      if (result.finishReason === 'length') throw new Error('Phase-2 output truncated (finish_reason=length).');
      parsed = normalizeConsolidationOutput(result.text, candidates);
    }
    const operations = planConsolidation({
      rootUserId, candidates, existingFacts, decisions: parsed.decisions,
      decayDays: 180, archiveDays: 365,
    });
    const summaryBudget = options.summaryTokenBudget ?? envInt('PROFILE_MEMORY_SUMMARY_TOKEN_BUDGET', 600, 64, 20_000);
    const [summary, tokenCount] = boundedSummary(parsed.memory_summary,
      operations.filter(operation => ['add', 'merge', 'replace'].includes(operation.action)).map(operation => operation.candidate),
      summaryBudget);
    return commitConsolidation(db, {
      userId: rootUserId, ownershipToken: token, runId, operations,
      summaryText: summary, summaryTokenCount: tokenCount, summaryTokenBudget: summaryBudget,
    });
  } catch (error) {
    return failConsolidation(db, rootUserId, token, runId, (error as Error).message,
      envInt('PROFILE_MEMORY_PHASE2_BACKOFF_SECONDS', 30, 1, 3600));
  } finally {
    clearInterval(heartbeat);
  }
}

/** 画像注入（读路径）：把可注入事实索引与相关记忆片段拼成 Markdown 用户画像段。 */
import type { Db } from '@/server/db';
import {
  PROFILE_SECTION_MAX_LINES, SLOT_INJECT_MIN_EFFECTIVE, effectiveConfidence,
} from './catalog';
import { LOCAL_ROOT_NAMESPACE, canonicalProfileUserId } from './namespaces';
import {
  getMemorySummary, listActiveProfileFactIndexRows, listActiveProfileFactsByIds,
  listMemoryChunks, recordInjectedMemoryUsage, refreshMemorySummary, type FactRow,
} from './repository';
import { USER_SECTION_TEMPLATE } from './prompts';
import {
  estimateTextTokens, memoryChunkQueryTokens, renderPrompt, selectRelevantMemoryChunks,
} from './text';

const DEFAULT_MAX_CHARS = 4000;

interface IndexedEntry {
  fact_id: string; profile_user_id: string; fact_type: string; claim: string;
  confidence: number; effective_confidence: number; slot_key: string;
  source_memory_output_ids: string[]; index_order: number;
}

interface SelectedItem {
  section: 'profile_fact' | 'profile_memory_summary';
  profileUserId: string; factId: string; sourceOutputIds: string[]; renderedLine: string;
}

interface NamespaceContext { text: string; items: SelectedItem[] }

function buildNamespaceContext(
  db: Db,
  namespace: string,
  query: string,
  scope: 'session' | 'global',
  maxChars: number,
): NamespaceContext {
  const memoryTokenBudget = Math.max(64, Math.floor(maxChars / 3));
  const summaryNamespace = canonicalProfileUserId(namespace);
  let summary = null;
  try {
    summary = refreshMemorySummary(db, summaryNamespace, Math.max(600, memoryTokenBudget));
  } catch (error) {
    console.warn(`[memory] summary refresh skipped for ${summaryNamespace}: ${(error as Error).message}`);
    summary = getMemorySummary(db, summaryNamespace);
  }

  const rawEntries = summary?.summary_index_json ?? [];
  const idsByNamespace = new Map<string, string[]>();
  for (const entry of rawEntries) {
    const owner = String(entry?.profile_user_id ?? '');
    const factId = String(entry?.fact_id ?? '');
    if (owner !== namespace || !factId) continue;
    const list = idsByNamespace.get(owner) ?? [];
    list.push(factId);
    idsByNamespace.set(owner, list);
  }
  const validated: Record<string, FactRow> = {};
  for (const [owner, factIds] of idsByNamespace) Object.assign(validated, listActiveProfileFactIndexRows(db, owner, factIds));

  const entries: IndexedEntry[] = [];
  const seen = new Set<string>();
  rawEntries.forEach((raw, index) => {
    const factId = String(raw?.fact_id ?? '');
    const owner = String(raw?.profile_user_id ?? '');
    if (!factId || seen.has(factId) || owner !== namespace) return;
    const fact = validated[factId];
    if (!fact) return;
    seen.add(factId);
    entries.push({
      fact_id: factId, profile_user_id: owner, fact_type: String(fact.fact_type ?? ''),
      claim: String(fact.content ?? ''), confidence: Number(fact.confidence ?? 0),
      effective_confidence: effectiveConfidence(fact.confidence, fact.slot_key, fact.updated_at),
      slot_key: String(fact.slot_key ?? ''),
      source_memory_output_ids: fact.active_source_memory_output_ids.length
        ? fact.active_source_memory_output_ids : fact.source_memory_output_ids,
      index_order: index,
    });
  });

  const queryTokens = memoryChunkQueryTokens(query);
  const isRelevant = (entry: IndexedEntry): boolean => {
    if (!queryTokens.size) return false;
    const haystack = `${entry.fact_type} ${entry.claim}`.toLowerCase();
    return [...queryTokens].some(token => haystack.includes(token));
  };
  const relevantIds = entries.filter(isRelevant).map(entry => entry.fact_id);
  const detailed = new Map<string, string>();
  for (const fact of listActiveProfileFactsByIds(db, namespace, relevantIds)) {
    if (fact.sensitivity !== 'low' && fact.sensitivity !== 'medium') continue;
    detailed.set(fact.id, String(fact.confidence ?? 0));
  }

  entries.sort((a, b) => {
    if (isRelevant(a) !== isRelevant(b)) return isRelevant(a) ? -1 : 1;
    if (Boolean(a.slot_key) !== Boolean(b.slot_key)) return a.slot_key ? -1 : 1;
    const left = a.effective_confidence || a.confidence;
    const right = b.effective_confidence || b.confidence;
    if (left !== right) return right - left;
    return a.index_order - b.index_order;
  });

  const memoryLines: string[] = [];
  const items: SelectedItem[] = [];
  const seenClaims = new Set<string>();
  for (const entry of entries) {
    if (items.length >= PROFILE_SECTION_MAX_LINES) break;
    if (entry.slot_key && entry.effective_confidence < SLOT_INJECT_MIN_EFFECTIVE) continue;
    const claim = entry.claim.trim();
    if (!claim) continue;
    const claimKey = `${entry.fact_type}\u0000${claim}`;
    if (seenClaims.has(claimKey)) continue;
    const confidence = detailed.get(entry.fact_id);
    const renderedLine = confidence === undefined
      ? `- [${scope}/index] ${claim}`
      : `- [${scope}] ${claim} (confidence=${Number(confidence).toFixed(2)})`;
    const candidate = `用户画像摘要：\n${[...memoryLines, renderedLine].join('\n')}`;
    if (estimateTextTokens(candidate) > memoryTokenBudget) continue;
    seenClaims.add(claimKey);
    memoryLines.push(renderedLine);
    items.push({
      section: confidence === undefined ? 'profile_memory_summary' : 'profile_fact',
      profileUserId: namespace, factId: entry.fact_id,
      sourceOutputIds: entry.source_memory_output_ids, renderedLine,
    });
  }

  const profileMemoryText = memoryLines.length ? `用户画像摘要：\n${memoryLines.join('\n')}` : '';
  const chunkCandidates = selectRelevantMemoryChunks(listMemoryChunks(db, namespace, 20), query, [], 5);
  const chunkLines: string[] = [];
  for (const chunk of chunkCandidates) {
    const rendered = `- ${chunk.summary}`;
    const chunkText = `最近相关历史片段：\n${[...chunkLines, rendered].join('\n')}`;
    if (estimateTextTokens([profileMemoryText, chunkText].filter(Boolean).join('\n\n')) > memoryTokenBudget) continue;
    chunkLines.push(rendered);
  }
  if (!memoryLines.length && !chunkLines.length) return { text: '', items: [] };

  const lines = [`当前用户：${namespace}`, `当前问题：${query || '未提供'}`, ''];
  if (memoryLines.length) lines.push('用户画像摘要：', ...memoryLines, '');
  if (chunkLines.length) lines.push('最近相关历史片段：', ...chunkLines, '');
  let text = lines.join('\n').trim();
  if (Array.from(text).length > maxChars) {
    text = `${Array.from(text).slice(0, Math.max(0, maxChars - 1)).join('').replace(/\s+$/, '')}…`;
  }
  const injected = items.filter(item => text.includes(item.renderedLine));
  if (injected.length) {
    try {
      recordInjectedMemoryUsage(db, {
        factRefs: injected.map(item => [item.profileUserId, item.factId] as const),
        sourceOutputIds: injected.flatMap(item => item.sourceOutputIds),
      });
    } catch (error) {
      console.warn(`[memory] usage persistence skipped for ${namespace}: ${(error as Error).message}`);
    }
  }
  return { text, items: injected };
}

export interface RenderMemorySectionInput {
  query?: string;
  chatSessionId?: string | null;
  maxChars?: number;
  personalizationEnabled: boolean;
}

export function renderMemorySection(db: Db, options: RenderMemorySectionInput): string {
  if (!options.personalizationEnabled) return '';
  const maxChars = options.maxChars ?? DEFAULT_MAX_CHARS;
  const query = options.query ?? '';
  const root = LOCAL_ROOT_NAMESPACE;
  const parts: string[] = [];
  if (options.chatSessionId) {
    const half = Math.max(512, Math.floor(maxChars / 2));
    const sessionText = buildNamespaceContext(db, `${root}-sess-${options.chatSessionId}`, query, 'session', half).text;
    if (sessionText) parts.push(`### 会话内画像\n\n${sessionText}`);
    const globalText = buildNamespaceContext(db, root, query, 'global', half).text;
    if (globalText) parts.push(`### 通用画像\n\n${globalText}`);
  } else {
    const globalText = buildNamespaceContext(db, root, query, 'global', maxChars).text;
    if (globalText) parts.push(globalText);
  }
  if (!parts.length) return '';
  return renderPrompt(USER_SECTION_TEMPLATE, { text: parts.join('\n\n') });
}

/** 记忆系统的纯函数工具：时间格式、JSON 口径、文本归一化、敏感度检测、未信任文本脱敏。 */
import { createHash } from 'node:crypto';

export function clamp(value: number, low = 0, high = 1): number {
  return Math.max(low, Math.min(high, value));
}

export function utcNowSeconds(date: Date = new Date()): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function isoMicros(date: Date): string {
  return date.toISOString().replace(/\.(\d{3})Z$/, '.$1000Z');
}

export function utcNowMicros(date: Date = new Date()): string {
  return isoMicros(date);
}

export function parseUtc(value: unknown): Date | null {
  if (value === null || value === undefined || value === '') return null;
  let text = String(value).trim();
  if (!text) return null;
  text = text.replace(' ', 'T');
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/.test(text)) text += 'Z';
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function isoSeconds(value: unknown): string {
  if (value instanceof Date) return utcNowSeconds(value);
  const parsed = parseUtc(value);
  return parsed ? utcNowSeconds(parsed) : String(value ?? '');
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortJson(value));
}

export function jsonText(value: unknown): string {
  return JSON.stringify(value ?? null);
}

function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(item => sortJson(item));
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) sorted[key] = sortJson(source[key]);
    return sorted;
  }
  return value;
}

export function jsonDecode<T>(value: unknown, fallback: T): T {
  if (value === null || value === undefined) return fallback;
  if (typeof value !== 'string') return value as T;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function normalizeList(value: unknown): string[] {
  if (value === null || value === undefined || value === '') return [];
  if (Array.isArray(value)) return value.map(item => String(item).trim()).filter(Boolean);
  if (typeof value === 'string') {
    try {
      const loaded: unknown = JSON.parse(value);
      if (Array.isArray(loaded)) return loaded.map(item => String(item).trim()).filter(Boolean);
    } catch { /* 非 JSON：按分隔符切 */ }
    return value.split(/[,，\s]+/).map(part => part.trim()).filter(Boolean);
  }
  return [String(value).trim()];
}

export function uniqueSorted(values: Iterable<string>): string[] {
  return [...new Set([...values].map(value => String(value)))].sort();
}

export function estimateTextTokens(text: unknown): number {
  const raw = String(text ?? '');
  if (!raw) return 0;
  return Math.max(1, Math.ceil(Buffer.byteLength(raw, 'utf8') / 3));
}

export function stripCodeFence(text: string): string {
  let value = String(text ?? '').trim();
  if (value.startsWith('```')) {
    value = value.replace(/^```(?:json)?/i, '').trim();
    value = value.replace(/```$/, '').trim();
  }
  return value;
}

const BRACKET_RE = /[（(][^（()）]*[)）]/gu;
const PUNCT_RE = /[^\p{L}\p{N}]+/gu;

export function normalizeFactClaim(value: unknown): string {
  const text = String(value ?? '').normalize('NFKC').replace(BRACKET_RE, '');
  return text.replace(PUNCT_RE, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
}

function lcsLength(left: string, right: string): number {
  if (!left.length || !right.length) return 0;
  let previous = new Array<number>(right.length + 1).fill(0);
  let current = new Array<number>(right.length + 1).fill(0);
  for (let i = 1; i <= left.length; i += 1) {
    for (let j = 1; j <= right.length; j += 1) {
      current[j] = left[i - 1] === right[j - 1]
        ? (previous[j - 1] ?? 0) + 1
        : Math.max(previous[j] ?? 0, current[j - 1] ?? 0);
    }
    const swap = previous;
    previous = current;
    current = swap;
  }
  return previous[right.length] ?? 0;
}

function charBigrams(text: string): Set<string> {
  const grams = new Set<string>();
  for (let index = 0; index + 1 < text.length; index += 1) grams.add(text.slice(index, index + 2));
  return grams;
}

export function claimSimilarity(left: string, right: string): number {
  const a = normalizeFactClaim(left);
  const b = normalizeFactClaim(right);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const ratio = (2 * lcsLength(a, b)) / (a.length + b.length);
  const gramsA = charBigrams(a);
  const gramsB = charBigrams(b);
  const union = new Set([...gramsA, ...gramsB]);
  const intersection = [...gramsA].filter(gram => gramsB.has(gram)).length;
  const jaccard = union.size ? intersection / union.size : 0;
  return Math.max(ratio, jaccard);
}

const CONTRASTING_TERM_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['fast', 'slow'], ['quick', 'slow'], ['rapid', 'gradual'], ['快', '慢'],
  ['high', 'low'], ['maximum', 'minimum'], ['高', '低'], ['大', '小'], ['多', '少'],
  ['like', 'dislike'], ['prefer', 'avoid'], ['喜欢', '不喜欢'], ['偏好', '回避'],
  ['支持', '反对'], ['agree', 'disagree'], ['早', '晚'], ['morning', 'evening'],
  ['白天', '晚上'], ['often', 'rarely'], ['经常', '很少'], ['formal', 'informal'],
  ['正式', '随意'], ['active', 'calm'], ['安静', '热闹'],
  ['中文', '英文'], ['中文', 'english'], ['汉语', '英语'], ['简体', '繁體'],
  ['简体', 'traditional'], ['simplified', 'traditional'],
];

export function hasContrastingTerms(left: string, right: string): boolean {
  const a = normalizeFactClaim(left);
  const b = normalizeFactClaim(right);
  for (const [termA, termB] of CONTRASTING_TERM_PAIRS) {
    const aInA = a.includes(termA), aInB = b.includes(termA);
    const bInA = a.includes(termB), bInB = b.includes(termB);
    if ((aInA && bInB) || (bInA && aInB)) return true;
  }
  return false;
}

const LANG_ZH_KEYWORDS = ['中文', '汉语', '普通话', '简体', 'chinese', 'simplified', 'mandarin'];
const LANG_TRADITIONAL_KEYWORDS = ['繁體', '繁体', 'traditional', 'traditional chinese'];
const LANG_NEGATION_CUES_CJK = [
  '不要', '不用', '不使用', '别用', '别再', '不再', '请勿', '不会', '拒绝',
  '不想', '不喜欢', '不希望', '不采用', '不含', '避免', '无需', '停止使用',
];
const LANG_NEGATION_VERB_RE = /\b(?:not|don't|doesn't|won't|cannot|can't|never|no longer|avoid(?:s|ed|ing)?|without|stop(?:ped|s)? using)(?:\s+\w+){0,2}\s+(?:use|uses|used|using|learn|learns|learning|speak|speaks|speaking|write|writes|writing|read|reads|reading|teach|teaches|teaching|talk|talking|communicate|communicates|communicating)\b/i;
const LANG_NEGATION_MIND_RE = /\b(?:don't|do not|doesn't)\s+mind\b/i;
const LANG_COMMUNICATE_KEYWORDS = [
  '交流', '教学', '回复', '回答', '授课', '讲解',
  'communicate', 'teach', 'lesson', 'reply', 'answer', 'respond', 'instruction',
];
const LANG_PREFER_KEYWORDS = ['偏好', '期望', '希望', '使用', '用', 'prefer', 'expect', 'use', 'communicates', 'prefers'];

export function languageClaimIsNegated(content: unknown): boolean {
  const raw = String(content ?? '').toLowerCase();
  if (!raw || !LANG_ZH_KEYWORDS.some(keyword => raw.includes(keyword))) return false;
  let firstLanguageAt = raw.length;
  for (const keyword of [...LANG_ZH_KEYWORDS, ...LANG_TRADITIONAL_KEYWORDS]) {
    const at = raw.indexOf(keyword);
    if (at !== -1 && at < firstLanguageAt) firstLanguageAt = at;
  }
  for (const cue of LANG_NEGATION_CUES_CJK) {
    const at = raw.indexOf(cue);
    if (at !== -1 && at < firstLanguageAt) return true;
  }
  if (LANG_NEGATION_MIND_RE.test(raw)) return false;
  const match = LANG_NEGATION_VERB_RE.exec(raw);
  return Boolean(match && (match.index ?? 0) < firstLanguageAt);
}

export function semanticCanonicalKey(factType: string, content: string): string | null {
  if (!content) return null;
  if (factType !== 'language_preference') return null;
  const text = normalizeFactClaim(content);
  if (!LANG_ZH_KEYWORDS.some(keyword => text.includes(keyword))) return null;
  if (languageClaimIsNegated(content)) return null;
  if (!LANG_COMMUNICATE_KEYWORDS.some(keyword => text.includes(keyword))
    && !LANG_PREFER_KEYWORDS.some(keyword => text.includes(keyword))) {
    return null;
  }
  if (LANG_TRADITIONAL_KEYWORDS.some(keyword => text.includes(keyword))) return 'lang_pref:zh-hant';
  return 'lang_pref:zh';
}

const SECRET_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(api[_ -]?key|access[_ -]?token|refresh[_ -]?token|password|passwd|secret)\b\s*[:=]\s*[^\s,;]+/gi,
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];
const INSTRUCTION_BLOCK_RE = /<(?:developer|system|instructions?|skill)[^>]*>[\s\S]*?<\/(?:developer|system|instructions?|skill)>/gi;

export function redactUntrustedText(value: unknown, limit = 12_000): string {
  let text = String(value ?? '');
  for (const pattern of SECRET_PATTERNS) text = text.replace(pattern, '[REDACTED_SECRET]');
  text = text.replace(INSTRUCTION_BLOCK_RE, '[REDACTED_INSTRUCTION_BLOCK]');
  return Array.from(text).slice(0, Math.max(0, Math.trunc(limit))).join('');
}

export function redactPayloadValue(value: unknown): unknown {
  if (typeof value === 'string') return redactUntrustedText(value, 500);
  if (Array.isArray(value)) return value.slice(0, 20).map(item => redactPayloadValue(item));
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const output: Record<string, unknown> = {};
    for (const key of Object.keys(source).slice(0, 20)) {
      output[Array.from(String(key)).slice(0, 80).join('')] = redactPayloadValue(source[key]);
    }
    return output;
  }
  return value;
}

const RESTRICTED_PATTERNS = [
  '密码', '密钥', 'token', 'api\\s*key', 'secret', '身份证', '银行卡', '银行账户',
  '住址', '家庭住址', 'private\\s*key',
];
const HIGH_SENSITIVITY_PATTERNS = ['健康', '疾病', '宗教', '政治', '性取向', '财务困境', '法律纠纷'];

export function detectSensitivity(text: string): 'low' | 'high' | 'restricted' {
  const lowered = String(text ?? '').toLowerCase();
  if (RESTRICTED_PATTERNS.some(pattern => new RegExp(pattern, 'i').test(lowered))) return 'restricted';
  if (HIGH_SENSITIVITY_PATTERNS.some(pattern => new RegExp(pattern, 'i').test(lowered))) return 'high';
  return 'low';
}

export function renderPrompt(template: string, vars: Record<string, unknown> = {}): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => (name in vars ? String(vars[name]) : ''));
}

export function memoryChunkQueryTokens(currentQuery: string, detectedConcepts: string[] = []): Set<string> {
  const text = [String(currentQuery ?? ''), ...detectedConcepts.map(String)].join(' ').toLowerCase();
  const tokens = new Set(text.split(/[^\p{L}\p{N}]+/u).filter(token => token.length >= 2));
  const cjkChars = text.match(/[\u3400-\u9fff]/g) ?? [];
  for (let index = 0; index + 1 < cjkChars.length; index += 1) {
    tokens.add(`${cjkChars[index]}${cjkChars[index + 1]}`);
  }
  return tokens;
}

export function selectRelevantMemoryChunks<T extends { summary?: unknown; tags?: unknown }>(
  chunks: T[],
  currentQuery: string,
  detectedConcepts: string[],
  limit: number,
): T[] {
  const concepts = detectedConcepts.map(item => String(item).toLowerCase()).filter(Boolean);
  const tokens = memoryChunkQueryTokens(currentQuery, detectedConcepts);
  if (!concepts.length && !tokens.size) return chunks.slice(0, limit);
  const selected: T[] = [];
  for (const chunk of chunks) {
    const tags = Array.isArray(chunk.tags) ? chunk.tags.map(String) : [];
    const haystack = `${chunk.summary ?? ''} ${tags.join(' ')}`.toLowerCase();
    const hit = (concepts.length && concepts.some(concept => haystack.includes(concept)))
      || (tokens.size && [...tokens].some(token => haystack.includes(token)));
    if (hit) selected.push(chunk);
    if (selected.length >= limit) break;
  }
  return selected;
}

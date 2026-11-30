/** 画像事实目录、可写集合与槽位目录：决定抽取闸门、注入排序与「一槽一条 active」。 */
export type Sensitivity = 'low' | 'medium' | 'high' | 'restricted';

export interface FactCatalogEntry {
  label: string;
  category: string;
  sensitivity: Sensitivity;
  contextPriority: number;
  payloadKeys: string[];
  autoExtract: boolean;
}

export const PROFILE_FACT_CATALOG: Record<string, FactCatalogEntry> = {
  language_preference: { label: '语言偏好', category: '基础偏好', sensitivity: 'low', contextPriority: 20, payloadKeys: ['language'], autoExtract: true },
  response_style: { label: '回答风格', category: '基础偏好', sensitivity: 'low', contextPriority: 30, payloadKeys: ['style_key', 'use_examples', 'verbosity', 'format'], autoExtract: true },
  interaction_preference: { label: '互动偏好', category: '基础偏好', sensitivity: 'low', contextPriority: 45, payloadKeys: ['mode', 'preference'], autoExtract: true },
  feedback_preference: { label: '反馈偏好', category: '基础偏好', sensitivity: 'low', contextPriority: 43, payloadKeys: ['feedback_style'], autoExtract: true },
  correction_preference: { label: '纠错偏好', category: '基础偏好', sensitivity: 'low', contextPriority: 42, payloadKeys: ['correction_style'], autoExtract: true },
  learning_goal: { label: '学习目标', category: '学习目标', sensitivity: 'medium', contextPriority: 10, payloadKeys: ['goal', 'deadline', 'priority'], autoExtract: true },
  target_exam: { label: '目标考试', category: '学习目标', sensitivity: 'medium', contextPriority: 11, payloadKeys: ['exam', 'deadline'], autoExtract: true },
  target_deadline: { label: '目标期限', category: '学习目标', sensitivity: 'medium', contextPriority: 12, payloadKeys: ['deadline', 'scope'], autoExtract: true },
  success_metric: { label: '成功标准', category: '学习目标', sensitivity: 'medium', contextPriority: 16, payloadKeys: ['metric'], autoExtract: true },
  learning_phase: { label: '学习阶段', category: '学习目标', sensitivity: 'medium', contextPriority: 18, payloadKeys: ['phase'], autoExtract: true },
  current_task: { label: '当前任务', category: '学习目标', sensitivity: 'medium', contextPriority: 14, payloadKeys: ['task', 'deadline', 'temporary'], autoExtract: true },
  education_stage: { label: '教育阶段', category: '学习背景', sensitivity: 'medium', contextPriority: 60, payloadKeys: ['stage'], autoExtract: false },
  grade_level: { label: '年级水平', category: '学习背景', sensitivity: 'medium', contextPriority: 61, payloadKeys: ['grade'], autoExtract: false },
  major_or_field: { label: '专业/领域', category: '学习背景', sensitivity: 'medium', contextPriority: 62, payloadKeys: ['field'], autoExtract: true },
  prior_knowledge: { label: '先验知识', category: '学习背景', sensitivity: 'medium', contextPriority: 24, payloadKeys: ['concepts', 'level'], autoExtract: true },
  course_context: { label: '课程上下文', category: '学习背景', sensitivity: 'medium', contextPriority: 63, payloadKeys: ['course'], autoExtract: true },
  project_context: { label: '项目上下文', category: '学习背景', sensitivity: 'medium', contextPriority: 64, payloadKeys: ['project'], autoExtract: true },
  learning_style: { label: '学习方式', category: '学习方式', sensitivity: 'low', contextPriority: 34, payloadKeys: ['style'], autoExtract: true },
  example_preference: { label: '例子偏好', category: '学习方式', sensitivity: 'low', contextPriority: 31, payloadKeys: ['example_type', 'frequency'], autoExtract: true },
  practice_preference: { label: '练习偏好', category: '学习方式', sensitivity: 'low', contextPriority: 35, payloadKeys: ['practice_type', 'frequency'], autoExtract: true },
  modality_preference: { label: '媒介偏好', category: '学习方式', sensitivity: 'low', contextPriority: 38, payloadKeys: ['modality'], autoExtract: true },
  difficulty_preference: { label: '难度偏好', category: '学习方式', sensitivity: 'low', contextPriority: 32, payloadKeys: ['level', 'avoid_too_easy'], autoExtract: true },
  pace_preference: { label: '节奏偏好', category: '学习方式', sensitivity: 'low', contextPriority: 33, payloadKeys: ['pace'], autoExtract: true },
  available_time: { label: '可用时间', category: '学习约束', sensitivity: 'medium', contextPriority: 50, payloadKeys: ['minutes', 'period'], autoExtract: true },
  study_schedule: { label: '学习时间安排', category: '学习约束', sensitivity: 'medium', contextPriority: 51, payloadKeys: ['available_days', 'daily_minutes', 'preferred_time'], autoExtract: true },
  attention_pattern: { label: '注意力模式', category: '学习约束', sensitivity: 'medium', contextPriority: 52, payloadKeys: ['pattern'], autoExtract: true },
  resource_constraint: { label: '资源约束', category: '学习约束', sensitivity: 'medium', contextPriority: 53, payloadKeys: ['constraint'], autoExtract: true },
  tool_environment: { label: '工具环境', category: '学习约束', sensitivity: 'medium', contextPriority: 54, payloadKeys: ['tools', 'platform'], autoExtract: true },
  accessibility_need: { label: '无障碍需求', category: '学习约束', sensitivity: 'medium', contextPriority: 40, payloadKeys: ['need'], autoExtract: true },
  motivation_driver: { label: '动机来源', category: '动机与阻碍', sensitivity: 'medium', contextPriority: 70, payloadKeys: ['driver'], autoExtract: true },
  confidence_state: { label: '信心状态', category: '动机与阻碍', sensitivity: 'medium', contextPriority: 36, payloadKeys: ['state'], autoExtract: true },
  frustration_trigger: { label: '挫败触发点', category: '动机与阻碍', sensitivity: 'medium', contextPriority: 37, payloadKeys: ['trigger'], autoExtract: true },
  learning_obstacle: { label: '学习阻碍', category: '动机与阻碍', sensitivity: 'medium', contextPriority: 22, payloadKeys: ['obstacle'], autoExtract: true },
  persistence_pattern: { label: '坚持模式', category: '动机与阻碍', sensitivity: 'medium', contextPriority: 71, payloadKeys: ['pattern'], autoExtract: true },
  scaffolding_level: { label: '脚手架程度', category: '教学适配', sensitivity: 'low', contextPriority: 25, payloadKeys: ['level'], autoExtract: true },
  hint_preference: { label: '提示偏好', category: '教学适配', sensitivity: 'low', contextPriority: 27, payloadKeys: ['hint_style'], autoExtract: true },
  challenge_preference: { label: '挑战偏好', category: '教学适配', sensitivity: 'low', contextPriority: 28, payloadKeys: ['challenge_level'], autoExtract: true },
  review_preference: { label: '复习偏好', category: '教学适配', sensitivity: 'low', contextPriority: 29, payloadKeys: ['review_style'], autoExtract: true },
  assessment_preference: { label: '测评偏好', category: '教学适配', sensitivity: 'low', contextPriority: 39, payloadKeys: ['assessment_style'], autoExtract: true },
};

export const PROFILE_FACT_TYPES: Record<string, true> = Object.fromEntries(
  Object.keys(PROFILE_FACT_CATALOG).map(factType => [factType, true]),
);

export const SENSITIVITY_RANK: Record<string, number> = { low: 0, medium: 1, high: 2, restricted: 3 };

/** 目录表的自有属性查找：挡住 constructor/toString 这类原型键。 */
export function ownEntry<T>(table: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

export const PROFILE_FACT_STATUSES: Record<string, true> = {
  active: true, outdated: true, deprecated: true, archived: true, conflicted: true, deleted: true,
};

export const AUTOMATIC_DURABLE_FACT_TYPES: Record<string, true> = {
  learning_goal: true, target_exam: true, target_deadline: true, success_metric: true,
  language_preference: true, response_style: true, interaction_preference: true,
  feedback_preference: true, correction_preference: true, learning_style: true,
  example_preference: true, practice_preference: true, modality_preference: true,
  difficulty_preference: true, pace_preference: true, accessibility_need: true,
  scaffolding_level: true, hint_preference: true, challenge_preference: true,
  review_preference: true, assessment_preference: true, course_context: true,
};

export const AGENT_WRITABLE_PROFILE_FACT_TYPES: Record<string, true> = {
  prior_knowledge: true, learning_goal: true, target_exam: true, target_deadline: true,
  success_metric: true, language_preference: true, response_style: true,
  interaction_preference: true, feedback_preference: true, correction_preference: true,
  learning_style: true, example_preference: true, practice_preference: true,
  modality_preference: true, difficulty_preference: true, pace_preference: true,
  accessibility_need: true, scaffolding_level: true, hint_preference: true,
  challenge_preference: true, review_preference: true, assessment_preference: true,
};

export const AUTHORITATIVE_PROFILE_PAYLOAD_KEYS: Record<string, true> = {
  mastery: true, mastery_score: true, quiz_result: true, quiz_score: true,
  correctness: true, error: true, error_type: true, error_count: true,
  order: true, order_id: true, permission: true, permissions: true,
  account: true, account_id: true, course_id: true, course_record: true, enrollment: true,
};

export interface SlotFamily { label: string; decayPerDay: number }

export const PROFILE_SLOT_FAMILIES: Record<string, SlotFamily> = {
  identity: { label: '身份与背景', decayPerDay: 1 },
  accessibility: { label: '无障碍需求', decayPerDay: 1 },
  goal: { label: '目标与期限', decayPerDay: 0.9995 },
  language: { label: '语言', decayPerDay: 0.999 },
  style: { label: '表达风格', decayPerDay: 0.995 },
  modality: { label: '呈现方式', decayPerDay: 0.995 },
  pacing: { label: '难度与节奏', decayPerDay: 0.997 },
  practice: { label: '练习与复习', decayPerDay: 0.997 },
  interaction: { label: '交互偏好', decayPerDay: 0.997 },
};

export const SLOT_INJECT_MIN_EFFECTIVE = 0.25;
export const SLOT_REINFORCE_BETA: Record<string, number> = { agent: 0.35, pipeline: 0.15 };
export const SLOT_REPLACE_BASE = 0.6;

export interface SlotCatalogEntry { label: string; family: string; factTypes: string[] }

export const PROFILE_SLOT_CATALOG: Record<string, SlotCatalogEntry> = {
  'identity.background': { label: '身份与背景', family: 'identity', factTypes: ['prior_knowledge'] },
  'accessibility.need': { label: '无障碍需求', family: 'accessibility', factTypes: ['accessibility_need'] },
  'goal.learning': { label: '学习目标', family: 'goal', factTypes: ['learning_goal'] },
  'goal.exam': { label: '目标考试', family: 'goal', factTypes: ['target_exam'] },
  'goal.deadline': { label: '期限', family: 'goal', factTypes: ['target_deadline'] },
  'goal.success_metric': { label: '目标检验标准', family: 'goal', factTypes: ['success_metric'] },
  'language.preference': { label: '语言偏好', family: 'language', factTypes: ['language_preference'] },
  'style.response': { label: '回答风格', family: 'style', factTypes: ['response_style'] },
  'style.examples': { label: '举例偏好', family: 'style', factTypes: ['example_preference'] },
  'style.hints': { label: '提示偏好', family: 'style', factTypes: ['hint_preference'] },
  'style.challenge': { label: '挑战偏好', family: 'style', factTypes: ['challenge_preference'] },
  'style.learning': { label: '学习方式', family: 'style', factTypes: ['learning_style'] },
  'modality.preference': { label: '呈现方式', family: 'modality', factTypes: ['modality_preference'] },
  'pacing.difficulty': { label: '难度偏好', family: 'pacing', factTypes: ['difficulty_preference'] },
  'pacing.pace': { label: '节奏偏好', family: 'pacing', factTypes: ['pace_preference'] },
  'pacing.scaffolding': { label: '讲解铺垫程度', family: 'pacing', factTypes: ['scaffolding_level'] },
  'practice.preference': { label: '练习偏好', family: 'practice', factTypes: ['practice_preference'] },
  'practice.review': { label: '复习偏好', family: 'practice', factTypes: ['review_preference'] },
  'practice.assessment': { label: '自测偏好', family: 'practice', factTypes: ['assessment_preference'] },
  'interaction.preference': { label: '交互偏好', family: 'interaction', factTypes: ['interaction_preference'] },
  'interaction.feedback': { label: '反馈偏好', family: 'interaction', factTypes: ['feedback_preference'] },
  'interaction.correction': { label: '纠错偏好', family: 'interaction', factTypes: ['correction_preference'] },
};

const FACT_TYPE_TO_SLOT: Record<string, string> = Object.fromEntries(
  Object.entries(PROFILE_SLOT_CATALOG).flatMap(([slotKey, entry]) => entry.factTypes.map(factType => [factType, slotKey])),
);

export function slotKeyForFact(factType: string): string | null {
  return ownEntry(FACT_TYPE_TO_SLOT, String(factType ?? '')) ?? null;
}

export function slotLabel(slotKey: string): string {
  return ownEntry(PROFILE_SLOT_CATALOG, String(slotKey ?? ''))?.label ?? '';
}

export function slotFamily(slotKey: string): string {
  return ownEntry(PROFILE_SLOT_CATALOG, String(slotKey ?? ''))?.family ?? '';
}

export function effectiveConfidence(confidence: unknown, slotKey: string | null | undefined, updatedAt: unknown, now: Date = new Date()): number {
  const base = Math.max(0, Math.min(1, Number(confidence ?? 0) || 0));
  const key = String(slotKey ?? '');
  if (!key) return base;
  const family = slotFamily(key);
  const decay = ownEntry(PROFILE_SLOT_FAMILIES, family)?.decayPerDay ?? 1;
  if (decay >= 1) return base;
  const reference = parseTime(updatedAt);
  if (!reference) return base;
  const days = Math.max(0, (now.getTime() - reference.getTime()) / 86_400_000);
  if (days <= 0) return base;
  return Math.max(0, Math.min(1, base * decay ** days));
}

export function replaceConfidence(managedBy = 'agent'): number {
  const beta = ownEntry(SLOT_REINFORCE_BETA, String(managedBy ?? '')) ?? SLOT_REINFORCE_BETA.pipeline ?? 0.15;
  return Math.round(Math.min(0.95, SLOT_REPLACE_BASE + beta * 0.5) * 10_000) / 10_000;
}

function parseTime(value: unknown): Date | null {
  if (value instanceof Date) return value;
  const text = String(value ?? '').trim();
  if (!text) return null;
  const normalized = text.replace(' ', 'T') + (/(?:Z|[+-]\d{2}:?\d{2})$/.test(text) ? '' : 'Z');
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export const PROFILE_SECTION_MAX_LINES = 8;
export const FACT_SIMILARITY_THRESHOLD = 0.8;

export function requireProfileFactType(factType: string): string {
  const value = String(factType ?? '').trim();
  if (!ownEntry(PROFILE_FACT_TYPES, value)) throw new Error(`Unsupported profile fact_type: ${value}`);
  return value;
}

export function normalizeProfileFactStatus(status: string | null | undefined): string {
  const normalized = String(status ?? 'active').trim().toLowerCase();
  if (!ownEntry(PROFILE_FACT_STATUSES, normalized)) throw new Error(`Unsupported profile fact status: ${status}`);
  return normalized;
}

export function normalizeProfileSensitivity(factType: string, sensitivity: string | null | undefined): string {
  const requested = String(sensitivity ?? '');
  const detected = ownEntry(SENSITIVITY_RANK, requested) === undefined ? 'low' : requested;
  const catalogDefault = ownEntry(PROFILE_FACT_CATALOG, factType)?.sensitivity ?? 'low';
  if ((ownEntry(SENSITIVITY_RANK, catalogDefault) ?? 0) > (ownEntry(SENSITIVITY_RANK, detected) ?? 0)) {
    return catalogDefault;
  }
  return detected;
}

/**
 * 本地存储：node:sqlite 的单文件数据库。所有表以学习会话 id 为业务主键，没有用户概念；
 * 课件原件放在 <dataDir>/documents/，提问附带的截图放在 <dataDir>/attachments/，模型上下文
 * （chat_messages / context_checkpoints）、译文缓存（translations）与截图记录（attachments）通过外键随会话级联删除。
 * 一个会话有一个或多个对话（conversations，对话栏顶部的标签页）：提问的界面消息、提问的模型上下文与 checkpoint
 * 属于某个对话并随它级联删除；讲解属于整个会话（conversation_id 为空），各对话共享。
 */
import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ImageMediaType } from '@/lib/images';
import { migrateChatBranchAnchors } from './learning/branches';

export type DbValue = string | number | bigint | null | Uint8Array;
export type DbRow = Record<string, unknown>;

const SCHEMA_VERSION = 12;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  custom_title INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0,
  document_id TEXT NOT NULL UNIQUE,
  file_name TEXT NOT NULL,
  file_type TEXT NOT NULL,
  file_size INTEGER NOT NULL,
  file_path TEXT,
  total_pages INTEGER NOT NULL,
  current_page INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_position ON sessions (position, id);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  conversation_id TEXT REFERENCES conversations(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL,
  role TEXT NOT NULL,
  page_number INTEGER NOT NULL,
  kind TEXT NOT NULL,
  content TEXT NOT NULL,
  quotes_json TEXT,
  attachments_json TEXT,
  reasoning TEXT,
  tools_json TEXT,
  status TEXT NOT NULL,
  error TEXT,
  request_id TEXT NOT NULL,
  parent_request_id TEXT,
  budget_json TEXT,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_session_sequence ON messages (session_id, sequence);
CREATE INDEX IF NOT EXISTS messages_conversation ON messages (conversation_id);
CREATE INDEX IF NOT EXISTS messages_conversation_request ON messages (conversation_id, request_id);
CREATE INDEX IF NOT EXISTS messages_conversation_parent ON messages (conversation_id, parent_request_id);

CREATE TABLE IF NOT EXISTS learning_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  sidebar_pinned INTEGER NOT NULL DEFAULT 1,
  sidebar_position TEXT NOT NULL DEFAULT 'left' CHECK (sidebar_position IN ('left', 'top')),
  explanation_panel_json TEXT,
  chat_panel_json TEXT,
  translation_json TEXT,
  last_session_id TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS app_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  conversation_id TEXT REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_messages_session ON chat_messages (session_id, id);
CREATE INDEX IF NOT EXISTS chat_messages_conversation ON chat_messages (conversation_id);
`;

/** 对话（v6）：一个会话的对话栏标签页，按 position 从左到右排列。 */
const CONVERSATIONS_SCHEMA = `
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  branch_path_json TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS conversations_session ON conversations (session_id, position);
`;

/** v6 时的对话表（还没有 branch_path_json）：迁移 6 用它建表，迁移 9 再补分支列。 */
const LEGACY_CONVERSATIONS_SCHEMA = `
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS conversations_session ON conversations (session_id, position);
`;

/** 模型上下文检查点：每个对话一个（v6 起；之前每个会话一个）。 */
const CHECKPOINTS_SCHEMA = `
CREATE TABLE IF NOT EXISTS context_checkpoints (
  conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  version INTEGER NOT NULL DEFAULT 0,
  format_version INTEGER NOT NULL DEFAULT 2,
  checkpoint_text TEXT NOT NULL DEFAULT '',
  covered_from_message_id INTEGER,
  covered_through_message_id INTEGER,
  source_message_count INTEGER NOT NULL DEFAULT 0,
  source_hash TEXT,
  compaction_model TEXT,
  last_prompt_hash TEXT,
  last_prompt_model TEXT,
  last_prompt_estimated_tokens INTEGER,
  last_prompt_reported_tokens INTEGER,
  last_prompt_through_message_id INTEGER,
  token_estimator_version TEXT NOT NULL,
  target_model TEXT,
  target_context_limit INTEGER,
  compaction_input_tokens INTEGER,
  checkpoint_tokens INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS context_checkpoints_session ON context_checkpoints (session_id);
`;

const CHECKPOINT_COLUMNS = `version, format_version, checkpoint_text, covered_from_message_id, covered_through_message_id,
  source_message_count, source_hash, compaction_model, last_prompt_hash, last_prompt_model, last_prompt_estimated_tokens,
  last_prompt_reported_tokens, last_prompt_through_message_id, token_estimator_version, target_model, target_context_limit,
  compaction_input_tokens, checkpoint_tokens, created_at, updated_at`;

/** 学习记忆 / 画像存储（v3）：单用户，命名空间仍沿用 nw-user-1 / -sess-<id>。 */
const MEMORY_SCHEMA = `
CREATE TABLE IF NOT EXISTS memory_learning_events (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  session_id TEXT,
  event_type TEXT NOT NULL,
  subject TEXT,
  concept_ids TEXT NOT NULL DEFAULT '[]',
  content TEXT NOT NULL,
  correctness TEXT,
  difficulty REAL,
  error_type TEXT,
  source TEXT,
  source_message_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS memory_learning_events_user ON memory_learning_events (user_id, created_at);

CREATE TABLE IF NOT EXISTS memory_chunks (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  chunk_type TEXT NOT NULL,
  summary TEXT NOT NULL,
  raw_ref TEXT NOT NULL DEFAULT '{}',
  tags TEXT NOT NULL DEFAULT '[]',
  source_event_ids TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS memory_chunks_user ON memory_chunks (user_id, updated_at);

CREATE TABLE IF NOT EXISTS profile_facts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  fact_type TEXT NOT NULL,
  content TEXT NOT NULL,
  structured_payload TEXT NOT NULL DEFAULT '{}',
  confidence REAL NOT NULL DEFAULT 0.5,
  sensitivity TEXT NOT NULL DEFAULT 'low',
  source_event_ids TEXT NOT NULL DEFAULT '[]',
  provider_refs TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'active',
  valid_from TEXT,
  valid_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  usage_count INTEGER NOT NULL DEFAULT 0,
  last_usage TEXT,
  source_updated_at TEXT,
  source_memory_output_ids TEXT NOT NULL DEFAULT '[]',
  active_source_memory_output_ids TEXT NOT NULL DEFAULT '[]',
  memory_pipeline_managed INTEGER NOT NULL DEFAULT 0,
  injectable INTEGER NOT NULL DEFAULT 1,
  conflict_group_id TEXT,
  slot_key TEXT
);
CREATE INDEX IF NOT EXISTS profile_facts_user_status ON profile_facts (user_id, status);
CREATE INDEX IF NOT EXISTS profile_facts_slot ON profile_facts (user_id, slot_key);
CREATE UNIQUE INDEX IF NOT EXISTS profile_facts_active_slot
  ON profile_facts (user_id, slot_key) WHERE status = 'active' AND slot_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS memory_audit_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  action TEXT NOT NULL,
  object_type TEXT NOT NULL,
  object_id TEXT,
  before_state TEXT NOT NULL DEFAULT '{}',
  after_state TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS memory_audit_logs_user ON memory_audit_logs (user_id, created_at);

CREATE TABLE IF NOT EXISTS memory_jobs (
  kind TEXT NOT NULL,
  user_id TEXT NOT NULL,
  job_key TEXT NOT NULL,
  source_session_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  last_outcome TEXT,
  worker_id TEXT,
  ownership_token TEXT,
  started_at TEXT,
  finished_at TEXT,
  lease_expires_at TEXT,
  next_retry_at TEXT,
  retry_remaining INTEGER NOT NULL DEFAULT 3,
  last_error TEXT,
  input_watermark TEXT,
  input_fingerprint TEXT,
  input_generation INTEGER NOT NULL DEFAULT 0,
  claimed_input_generation INTEGER,
  claimed_input_watermark TEXT,
  claimed_input_fingerprint TEXT,
  last_success_watermark TEXT,
  last_success_fingerprint TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (kind, user_id, job_key)
);
CREATE INDEX IF NOT EXISTS memory_jobs_claim ON memory_jobs (kind, status, lease_expires_at, next_retry_at);

CREATE TABLE IF NOT EXISTS memory_summaries (
  user_id TEXT PRIMARY KEY,
  summary_text TEXT NOT NULL DEFAULT '',
  token_count INTEGER NOT NULL DEFAULT 0,
  source_run_id TEXT,
  source_fact_ids TEXT NOT NULL DEFAULT '[]',
  summary_index_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS session_memory_outputs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  source_session_id TEXT NOT NULL,
  course_profile_id TEXT,
  source_cursor INTEGER NOT NULL DEFAULT 0,
  source_fingerprint TEXT NOT NULL,
  source_updated_at TEXT NOT NULL,
  candidates_json TEXT NOT NULL DEFAULT '[]',
  session_summary TEXT NOT NULL DEFAULT '',
  source_outcome TEXT NOT NULL DEFAULT 'uncertain',
  outcome TEXT NOT NULL,
  generated_at TEXT NOT NULL,
  usage_count INTEGER NOT NULL DEFAULT 0,
  last_usage TEXT,
  selected_for_phase2 INTEGER NOT NULL DEFAULT 0,
  selected_source_fingerprint TEXT,
  UNIQUE (user_id, source_session_id)
);
CREATE INDEX IF NOT EXISTS session_memory_outputs_rank ON session_memory_outputs (user_id, usage_count, last_usage);

CREATE TABLE IF NOT EXISTS consolidation_runs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL,
  ownership_token TEXT NOT NULL,
  input_watermark TEXT,
  completion_watermark TEXT,
  selection_fingerprint TEXT NOT NULL,
  baseline_run_id TEXT,
  selection_diff TEXT NOT NULL DEFAULT '{"added":[],"modified":[],"removed":[]}',
  summary_text TEXT,
  failure TEXT,
  created_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS consolidation_runs_user_status ON consolidation_runs (user_id, status, completed_at);

CREATE TABLE IF NOT EXISTS selection_snapshots (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  source_output_id TEXT NOT NULL,
  source_session_id TEXT NOT NULL,
  source_fingerprint TEXT NOT NULL,
  source_updated_at TEXT NOT NULL,
  output_snapshot TEXT NOT NULL,
  created_at TEXT NOT NULL,
  committed_at TEXT,
  is_successful_baseline INTEGER NOT NULL DEFAULT 0,
  UNIQUE (run_id, source_output_id)
);
`;

/** v11: an empty extraction is still a successful scan; a pending job can still be cooling down. */
const MEMORY_PROGRESS = `
ALTER TABLE memory_jobs ADD COLUMN last_success_cursor INTEGER NOT NULL DEFAULT 0;
ALTER TABLE memory_jobs ADD COLUMN last_success_at TEXT;
ALTER TABLE profile_facts ADD COLUMN user_disabled INTEGER NOT NULL DEFAULT 0;
CREATE TRIGGER release_session_extraction AFTER DELETE ON sessions BEGIN
  DELETE FROM memory_jobs WHERE kind = 'phase1' AND source_session_id = OLD.id;
END;
`;

const RESTORE_MEMORY_STATE = `
DELETE FROM memory_jobs WHERE kind = 'phase1'
  AND NOT EXISTS (SELECT 1 FROM sessions WHERE id = memory_jobs.source_session_id);
UPDATE memory_jobs AS j SET last_success_cursor = o.source_cursor FROM session_memory_outputs AS o
  WHERE j.kind = 'phase1' AND j.user_id = o.user_id AND j.source_session_id = o.source_session_id;
UPDATE memory_jobs SET last_success_at = (
  SELECT completed_at FROM consolidation_runs WHERE user_id = memory_jobs.user_id AND status = 'succeeded'
  ORDER BY completed_at DESC, rowid DESC LIMIT 1
) WHERE kind = 'phase2';
UPDATE memory_jobs SET input_fingerprint = (
  SELECT selection_fingerprint FROM consolidation_runs WHERE user_id = memory_jobs.user_id AND status = 'failed'
  ORDER BY completed_at DESC, rowid DESC LIMIT 1
) WHERE kind = 'phase2' AND status IN ('backoff', 'exhausted');

-- Only the user's latest explicit status change counts. Automatic expiry, supersession and
-- confidence adjustments are not decisions about whether to use a preference.
WITH decisions AS (
  SELECT user_id, object_id, json_extract(after_state, '$.status') AS status,
    ROW_NUMBER() OVER (PARTITION BY user_id, object_id ORDER BY rowid DESC) AS rank
  FROM memory_audit_logs WHERE object_type = 'user_profile_facts' AND action = 'manage_profile_slot'
    AND json_valid(after_state) AND EXISTS (SELECT 1 FROM json_each(after_state, '$.changed') WHERE value = 'status')
)
UPDATE profile_facts AS f SET user_disabled = 1, status = 'outdated', injectable = 0 FROM decisions AS d
WHERE f.user_id = d.user_id AND f.id = d.object_id AND d.rank = 1 AND d.status = 'outdated' AND f.status <> 'deleted';

`;

const RESTORE_SLOT_SUPPORT = `
-- 旧版槽值替换会累积上一个值的有效来源。只修复能用审计快照证明的替换，不按时间猜测。
WITH changes AS MATERIALIZED (
  SELECT rowid AS ordinal, user_id, object_id, action, before_state, after_state
  FROM memory_audit_logs
  WHERE object_type = 'user_profile_facts' AND json_valid(before_state) AND json_valid(after_state)
    AND action IN ('edit_profile_slot', 'restore_profile_slot_value', 'slot_profile_fact', 'memory_merge', 'add_profile_fact')
), revisions AS (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY user_id, object_id ORDER BY ordinal DESC) AS rank
  FROM changes WHERE action IN ('edit_profile_slot', 'restore_profile_slot_value') OR (action = 'slot_profile_fact' AND (
    json_extract(before_state, '$.content') <> json_extract(after_state, '$.content')
    OR (json_extract(before_state, '$.status') <> 'active' AND json_extract(after_state, '$.status') = 'active')))
), replacements AS (
  SELECT f.id, f.user_id, r.ordinal, f.active_source_memory_output_ids AS live, r.before_state, r.after_state,
    r.action <> 'slot_profile_fact' OR EXISTS (
      SELECT value FROM json_each(r.after_state, '$.source_event_ids') WHERE value GLOB 'tool_call:*'
      EXCEPT SELECT value FROM json_each(r.before_state, '$.source_event_ids')
    ) AS manual
  FROM revisions r JOIN profile_facts f ON f.id = r.object_id AND f.user_id = r.user_id
  WHERE r.rank = 1 AND f.content = json_extract(r.after_state, '$.content')
    AND f.memory_pipeline_managed = 1 AND f.status <> 'deleted' AND json_valid(f.active_source_memory_output_ids)
), renewed AS (
  -- 同一课件重新提取会复用输出 ID。替换之后重新加入的支撑不能被当作前任的残留。
  SELECT r.id, added.value AS source FROM replacements r JOIN changes c
    ON c.user_id = r.user_id AND c.object_id = r.id AND c.ordinal > r.ordinal
  JOIN json_each(c.after_state, '$.active_source_memory_output_ids') added
  WHERE added.value NOT IN (SELECT value FROM json_each(c.before_state, '$.active_source_memory_output_ids'))
), repaired AS MATERIALIZED (
  SELECT id, manual, CASE WHEN manual THEN '[]' ELSE (
    SELECT json_group_array(value) FROM json_each(live) WHERE value NOT IN (
      SELECT value FROM json_each(before_state, '$.active_source_memory_output_ids')
      EXCEPT SELECT source FROM renewed WHERE renewed.id = replacements.id
    )) END AS support
  FROM replacements WHERE manual OR EXISTS (
    SELECT value FROM json_each(after_state, '$.active_source_memory_output_ids')
    EXCEPT SELECT value FROM json_each(before_state, '$.active_source_memory_output_ids')
  )
)
UPDATE profile_facts AS f SET memory_pipeline_managed = NOT r.manual, active_source_memory_output_ids = r.support,
  status = CASE WHEN NOT r.manual AND r.support = '[]' AND f.status = 'active' THEN 'outdated' ELSE f.status END,
  injectable = CASE WHEN NOT r.manual AND r.support = '[]' THEN 0 ELSE f.injectable END
FROM repaired AS r WHERE f.id = r.id;
`;

/** Older clients could allocate the same sequence while an edit and an explanation were both saving. */
function repairMessageOrder(db: Db): void {
  db.exec(`WITH affected AS (
    SELECT session_id FROM messages GROUP BY session_id, sequence HAVING COUNT(*) > 1
  ), ranked AS MATERIALIZED (
    SELECT id, ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY sequence, rowid) - 1 AS ordinal
    FROM messages WHERE session_id IN (SELECT session_id FROM affected)
  ) UPDATE messages SET sequence = ranked.ordinal FROM ranked WHERE messages.id = ranked.id`);
}

/** 解除关联只约束已确认的来源版本；整理重试不得重新添加它，新的提取仍可独立提供证据。 */
const EVIDENCE_UNLINKS = `
CREATE TABLE IF NOT EXISTS profile_evidence_unlinks (
  output_id TEXT NOT NULL REFERENCES session_memory_outputs(id) ON DELETE CASCADE,
  source_fingerprint TEXT NOT NULL,
  fact_id TEXT NOT NULL REFERENCES profile_facts(id) ON DELETE CASCADE,
  ref TEXT NOT NULL,
  PRIMARY KEY (output_id, source_fingerprint, fact_id, ref)
) WITHOUT ROWID;
`;

/** 同一页、目标语言下的各分片独立保存，普通页面与旧缓存均使用第 0 片。 */
const TRANSLATIONS_SCHEMA = `
CREATE TABLE IF NOT EXISTS translations (
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  page_number INTEGER NOT NULL,
  target_language TEXT NOT NULL,
  fragment INTEGER NOT NULL DEFAULT 0,
  source_hash TEXT NOT NULL,
  content TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (session_id, page_number, target_language, fragment)
);
`;

/** 旧版一页只有一条记录，原样移入首片，保留其来源摘要和断点。 */
function migrateTranslationCache(db: Db): void {
  const columns = db.all<{ name: string }>('PRAGMA table_info(translations)');
  if (!columns.length) { db.exec(TRANSLATIONS_SCHEMA); return; }
  if (columns.some(column => column.name === 'fragment')) return;
  db.exec(`ALTER TABLE translations RENAME TO translations_legacy;
    ${TRANSLATIONS_SCHEMA}
    INSERT INTO translations (session_id, page_number, target_language, source_hash, content, updated_at)
      SELECT session_id, page_number, target_language, source_hash, content, updated_at FROM translations_legacy;
    DROP TABLE translations_legacy;`);
}

/** 提问附带的截图（v5）：图片文件在 <dataDir>/attachments/，这里记归属，随会话级联删除。 */
const ATTACHMENTS_SCHEMA = `
CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  media_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS attachments_session ON attachments (session_id);
`;

/**
 * 逐版本迁移：从 v1 起补 reasoning 列，从 v2 起补学习记忆/画像表，从 v3 起补翻译设置与译文缓存，
 * 从 v4 起补消息的截图引用与截图表，从 v5 起补对话（每个会话原有的问答归入第一个对话，它的 id 沿用会话 id，
 * 检查点改为按对话存），从 v6 起补课件的磁盘路径（空 = 课件副本在数据目录里）与上次停留的会话，
 * 从 v7 起补回答的工具调用记录（思考过程里显示），从 v8 起补提问分支树（父节点）与当前分支路径、回答的上下文预算。
 */
const MIGRATIONS: Readonly<Record<number, readonly string[]>> = {
  2: ['ALTER TABLE messages ADD COLUMN reasoning TEXT'],
  3: [MEMORY_SCHEMA],
  4: ['ALTER TABLE learning_settings ADD COLUMN translation_json TEXT', TRANSLATIONS_SCHEMA],
  5: ['ALTER TABLE messages ADD COLUMN attachments_json TEXT', ATTACHMENTS_SCHEMA],
  6: [
    `${LEGACY_CONVERSATIONS_SCHEMA}
    INSERT INTO conversations (id, session_id, position, created_at) SELECT id, id, 0, created_at FROM sessions;`,
    `ALTER TABLE messages ADD COLUMN conversation_id TEXT REFERENCES conversations(id) ON DELETE CASCADE;
    UPDATE messages SET conversation_id = session_id WHERE kind = 'question';
    CREATE INDEX messages_conversation ON messages (conversation_id);`,
    `ALTER TABLE chat_messages ADD COLUMN conversation_id TEXT REFERENCES conversations(id) ON DELETE CASCADE;
    UPDATE chat_messages SET conversation_id = session_id
      WHERE (CASE WHEN json_valid(content) THEN json_extract(content, '$.kind') END) IS NOT 'explain';
    CREATE INDEX chat_messages_conversation ON chat_messages (conversation_id);`,
    `ALTER TABLE context_checkpoints RENAME TO context_checkpoints_v5;
    ${CHECKPOINTS_SCHEMA}
    INSERT INTO context_checkpoints (conversation_id, session_id, ${CHECKPOINT_COLUMNS})
      SELECT session_id, session_id, ${CHECKPOINT_COLUMNS} FROM context_checkpoints_v5;
    DROP TABLE context_checkpoints_v5;`,
  ],
  7: [
    'ALTER TABLE sessions ADD COLUMN file_path TEXT',
    'ALTER TABLE learning_settings ADD COLUMN last_session_id TEXT',
  ],
  8: ['ALTER TABLE messages ADD COLUMN tools_json TEXT'],
  9: [
    'ALTER TABLE messages ADD COLUMN parent_request_id TEXT',
    'ALTER TABLE messages ADD COLUMN budget_json TEXT',
    'ALTER TABLE conversations ADD COLUMN branch_path_json TEXT',
    // 旧库的线性问答变成一条链：同轮 user / assistant 共享父节点（上一轮的 request_id），
    // 首轮为根；branch_path_json 保持 NULL（仍是线性对话，不启用分支过滤）。
    `UPDATE messages SET parent_request_id = (
      SELECT turn.parent_request_id FROM (
        SELECT conversation_id, request_id, MIN(sequence) AS first_sequence,
          LAG(request_id) OVER (PARTITION BY conversation_id ORDER BY MIN(sequence), request_id) AS parent_request_id
        FROM messages WHERE conversation_id IS NOT NULL AND kind = 'question'
        GROUP BY conversation_id, request_id
      ) AS turn
      WHERE turn.conversation_id = messages.conversation_id AND turn.request_id = messages.request_id
    ) WHERE conversation_id IS NOT NULL AND kind = 'question'`,
    'CREATE INDEX messages_conversation_request ON messages (conversation_id, request_id)',
    'CREATE INDEX messages_conversation_parent ON messages (conversation_id, parent_request_id)',
  ],
  10: [
    'ALTER TABLE sessions ADD COLUMN position INTEGER NOT NULL DEFAULT 0',
    `WITH ranked AS (
      SELECT id, ROW_NUMBER() OVER (ORDER BY updated_at DESC, id ASC) - 1 AS position FROM sessions
    ) UPDATE sessions SET position = (SELECT position FROM ranked WHERE ranked.id = sessions.id)`,
    'CREATE INDEX sessions_position ON sessions (position, id)',
    "ALTER TABLE learning_settings ADD COLUMN sidebar_position TEXT NOT NULL DEFAULT 'left' CHECK (sidebar_position IN ('left', 'top'))",
  ],
  11: [MEMORY_SCHEMA, MEMORY_PROGRESS, RESTORE_MEMORY_STATE],
  12: [EVIDENCE_UNLINKS, RESTORE_SLOT_SUPPORT],
};

export interface RunResult { changes: number; lastInsertRowid: number }

/** 同步 SQLite 薄封装：绑定参数把布尔/日期/undefined 收敛成 SQLite 可存值。 */
export class Db {
  readonly raw: DatabaseSync;
  private depth = 0;

  constructor(readonly file: string) {
    this.raw = new DatabaseSync(file);
  }

  private bind(params: readonly unknown[]): DbValue[] {
    return params.map((value) => {
      if (value === undefined) return null;
      if (value === null) return null;
      if (typeof value === 'boolean') return value ? 1 : 0;
      if (value instanceof Date) return value.getTime();
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint' || value instanceof Uint8Array) {
        return value;
      }
      return JSON.stringify(value);
    });
  }

  exec(sql: string): void {
    this.raw.exec(sql);
  }

  get<T = DbRow>(sql: string, params: readonly unknown[] = []): T | undefined {
    return this.raw.prepare(sql).get(...this.bind(params)) as T | undefined;
  }

  all<T = DbRow>(sql: string, params: readonly unknown[] = []): T[] {
    return this.raw.prepare(sql).all(...this.bind(params)) as T[];
  }

  run(sql: string, params: readonly unknown[] = []): RunResult {
    const result = this.raw.prepare(sql).run(...this.bind(params));
    return { changes: Number(result.changes), lastInsertRowid: Number(result.lastInsertRowid) };
  }

  /** 嵌套调用用 SAVEPOINT，异常回滚。 */
  transaction<T>(work: () => T): T {
    const depth = this.depth;
    const savepoint = `deckrush_sp_${depth}`;
    this.raw.exec(depth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${savepoint}`);
    this.depth++;
    try {
      const value = work();
      this.raw.exec(depth === 0 ? 'COMMIT' : `RELEASE ${savepoint}`);
      return value;
    } catch (cause) {
      try {
        this.raw.exec(depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`);
      } catch { /* SQLite may already have rolled back the transaction. Preserve the original error. */ }
      throw cause;
    } finally {
      this.depth = depth;
    }
  }

  close(): void {
    this.raw.close();
  }
}

export function databasePath(dataDir: string): string {
  return join(dataDir, 'deckrush.db');
}

export function documentsDir(dataDir: string): string {
  return join(dataDir, 'documents');
}

export function attachmentsDir(dataDir: string): string {
  return join(dataDir, 'attachments');
}

/** 一张截图的文件：<dataDir>/attachments/<id>.<png|jpg>。 */
export function attachmentPath(dataDir: string, id: string, mediaType: ImageMediaType): string {
  return join(attachmentsDir(dataDir), `${id}.${mediaType === 'image/png' ? 'png' : 'jpg'}`);
}

/** 打开（必要时创建）数据目录里的数据库：WAL、外键、busy timeout，POSIX 下文件 0600。 */
export function openDatabase(dataDir: string): Db {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  mkdirSync(documentsDir(dataDir), { recursive: true, mode: 0o700 });
  mkdirSync(attachmentsDir(dataDir), { recursive: true, mode: 0o700 });
  const db = new Db(databasePath(dataDir));
  try {
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA foreign_keys = ON');
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec('PRAGMA synchronous = NORMAL');
    const version = Number(db.get<{ user_version: number }>('PRAGMA user_version')?.user_version ?? 0);
    if (version > SCHEMA_VERSION) throw new Error(`数据库版本 ${version} 高于当前程序支持的版本 ${SCHEMA_VERSION}。`);
    if (version < SCHEMA_VERSION) {
      db.transaction(() => {
        if (version === 0) {
          db.exec(SCHEMA);
          db.exec(CONVERSATIONS_SCHEMA);
          db.exec(CHECKPOINTS_SCHEMA);
          db.exec(MEMORY_SCHEMA);
          db.exec(MEMORY_PROGRESS);
          db.exec(EVIDENCE_UNLINKS);
          db.exec(TRANSLATIONS_SCHEMA);
          db.exec(ATTACHMENTS_SCHEMA);
        } else {
          for (let next = version + 1; next <= SCHEMA_VERSION; next += 1) {
            for (const statement of MIGRATIONS[next] ?? []) db.exec(statement);
            if (next === 12) {
              migrateChatBranchAnchors(db);
              if (db.get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'messages'")) repairMessageOrder(db);
              if (db.get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'chat_messages'")) {
                // v10 的空结果没有输出行。领取时间只有秒精度，不能把此后（含同秒）新写的消息算进去。
                db.exec(`UPDATE memory_jobs AS j SET last_success_cursor = COALESCE((
                  SELECT MAX(id) FROM chat_messages m WHERE m.session_id = j.source_session_id
                    AND m.created_at < unixepoch(j.started_at) * 1000
                ), 0) WHERE j.kind = 'phase1' AND j.status = 'succeeded' AND j.last_success_cursor = 0
                  AND (j.last_outcome = 'succeeded_no_output' OR (j.last_outcome = 'up_to_date' AND j.last_success_fingerprint IS NOT NULL))`);
              }
              migrateTranslationCache(db);
            }
          }
        }
        db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
      });
    }
    if (process.platform !== 'win32') chmodSync(db.file, 0o600);
    return db;
  } catch (cause) {
    db.close();
    throw cause;
  }
}

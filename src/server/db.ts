/**
 * 本地存储：node:sqlite 的单文件数据库。所有表以学习会话 id 为业务主键，没有用户概念；
 * 课件原件放在 <dataDir>/documents/，模型上下文（chat_messages / context_checkpoints）
 * 通过外键随会话级联删除。
 */
import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type DbValue = string | number | bigint | null | Uint8Array;
export type DbRow = Record<string, unknown>;

const SCHEMA_VERSION = 2;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  custom_title INTEGER NOT NULL DEFAULT 0,
  document_id TEXT NOT NULL UNIQUE,
  file_name TEXT NOT NULL,
  file_type TEXT NOT NULL,
  file_size INTEGER NOT NULL,
  total_pages INTEGER NOT NULL,
  current_page INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL,
  role TEXT NOT NULL,
  page_number INTEGER NOT NULL,
  kind TEXT NOT NULL,
  content TEXT NOT NULL,
  quotes_json TEXT,
  reasoning TEXT,
  status TEXT NOT NULL,
  error TEXT,
  request_id TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_session_sequence ON messages (session_id, sequence);

CREATE TABLE IF NOT EXISTS learning_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  sidebar_pinned INTEGER NOT NULL DEFAULT 1,
  explanation_panel_json TEXT,
  chat_panel_json TEXT,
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
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_messages_session ON chat_messages (session_id, id);

CREATE TABLE IF NOT EXISTS context_checkpoints (
  session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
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
`;

/** 逐版本迁移：只有递增版本才执行，已存在的 v1 库补 reasoning 列。 */
const MIGRATIONS: Readonly<Record<number, readonly string[]>> = {
  2: ['ALTER TABLE messages ADD COLUMN reasoning TEXT'],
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
    const savepoint = `deckrush_sp_${this.depth}`;
    this.raw.exec(this.depth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${savepoint}`);
    this.depth += 1;
    try {
      const value = work();
      this.depth -= 1;
      this.raw.exec(this.depth === 0 ? 'COMMIT' : `RELEASE ${savepoint}`);
      return value;
    } catch (cause) {
      this.depth -= 1;
      try {
        this.raw.exec(this.depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${savepoint}`);
      } catch { /* 回滚失败时保留原始异常 */ }
      throw cause;
    }
  }

  close(): void {
    this.raw.close();
  }
}

export function documentsDir(dataDir: string): string {
  return join(dataDir, 'documents');
}

/** 打开（必要时创建）数据目录里的数据库：WAL、外键、busy timeout，POSIX 下文件 0600。 */
export function openDatabase(dataDir: string): Db {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  mkdirSync(documentsDir(dataDir), { recursive: true, mode: 0o700 });
  const db = new Db(join(dataDir, 'deckrush.db'));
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
        } else {
          for (let next = version + 1; next <= SCHEMA_VERSION; next += 1) {
            for (const statement of MIGRATIONS[next] ?? []) db.exec(statement);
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

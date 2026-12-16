// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '@/server/db';
import { readBranchPath, threadRows } from '@/server/learning/branches';
import { saveMessages } from '@/server/learning/store';
import { scanEligibleSessions } from '@/server/memory/phase1';

const SESSIONS_TABLE = `
  CREATE TABLE sessions (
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
  INSERT INTO sessions (id, title, document_id, file_name, file_type, file_size, total_pages, created_at, updated_at, last_used_at)
  VALUES ('session-1', '旧会话', 'document-1', '旧课件.pdf', 'pdf', 12, 3, 1, 2, 2);
`;

/** 旧结构（v4 之前）的学习设置：还没有 translation_json 列。 */
const LEGACY_SETTINGS_TABLE = `
  CREATE TABLE learning_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    sidebar_pinned INTEGER NOT NULL DEFAULT 1,
    explanation_panel_json TEXT,
    chat_panel_json TEXT,
    updated_at INTEGER NOT NULL
  );
  INSERT INTO learning_settings (id, sidebar_pinned, chat_panel_json, updated_at)
  VALUES (1, 0, '{"collapsed":true,"width":512}', 3);
`;

/** messages 在 v2～v4 的结构：已有 reasoning 列，还没有截图引用（attachments_json）。 */
const MESSAGES_TABLE = `
  CREATE TABLE messages (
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
`;

/** 模型上下文在 v1～v5 的结构：每个会话一个 chat_messages 序列与一个以会话 id 为主键的 checkpoint。 */
const MODEL_CONTEXT_TABLES = `
  CREATE TABLE chat_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE context_checkpoints (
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

const V10_STATE = `
  DROP TRIGGER release_session_extraction;
  ALTER TABLE memory_jobs DROP COLUMN last_success_cursor;
  ALTER TABLE memory_jobs DROP COLUMN last_success_at;
  ALTER TABLE profile_facts DROP COLUMN user_disabled;
  PRAGMA user_version = 10;
`;

/** 旧库逐版本升级到当前结构：补列、补表且保留已有数据。 */
describe('database migration', () => {
  it('can write again after a deferred commit fails and after a nested rollback', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'acelearn-transaction-'));
    const db = openDatabase(dataDir);
    try {
      db.exec(`CREATE TABLE parent(id INTEGER PRIMARY KEY);
        CREATE TABLE child(id INTEGER REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED)`);
      expect(() => db.transaction(() => db.run('INSERT INTO child VALUES (1)'))).toThrow(/FOREIGN KEY/);
      expect(db.raw.isTransaction).toBe(false);
      db.transaction(() => {
        db.run('INSERT INTO parent VALUES (2)');
        expect(() => db.transaction(() => {
          db.run('INSERT INTO child VALUES (3)');
          throw new Error('cancel nested');
        })).toThrow('cancel nested');
        db.transaction(() => db.run('INSERT INTO child VALUES (2)'));
      });
      expect(db.all('SELECT * FROM child')).toEqual([{ id: 2 }]);
    } finally { db.close(); rmSync(dataDir, { recursive: true, force: true }); }
  });

  it('upgrades a v11 cache without losing ordinary translations and accepts another fragment', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'acelearn-v11-cache-'));
    try {
      const old = openDatabase(dataDir);
      try {
        old.exec(`PRAGMA user_version = 11;
          DROP TABLE profile_evidence_unlinks;
          INSERT INTO sessions (id,title,document_id,file_name,file_type,file_size,total_pages,created_at,updated_at,last_used_at)
            VALUES ('s','A','a','a.pdf','pdf',1,1,1,1,1);
          DROP TABLE translations;
          CREATE TABLE translations (session_id TEXT, page_number INTEGER, target_language TEXT,
            source_hash TEXT, content TEXT, updated_at INTEGER, PRIMARY KEY(session_id,page_number,target_language));
          INSERT INTO translations VALUES ('s',1,'en','old','["cached"]',10);`);
      } finally { old.close(); }
      const db = openDatabase(dataDir);
      try {
        db.run(`INSERT INTO translations (session_id,page_number,target_language,fragment,source_hash,content,updated_at)
          VALUES ('s',1,'en',1,'other','["fragment"]',11)`);
        expect(db.all('SELECT fragment,content FROM translations ORDER BY fragment'))
          .toEqual([{ fragment: 0, content: '["cached"]' }, { fragment: 1, content: '["fragment"]' }]);
        db.run("DELETE FROM sessions WHERE id = 's'");
        expect(db.get('SELECT 1 FROM translations')).toBeUndefined();
      } finally { db.close(); }
    } finally { rmSync(dataDir, { recursive: true, force: true }); }
  });

  it('restores an empty v10 extraction only up to its collection time and keeps later messages eligible', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'acelearn-empty-upgrade-'));
    try {
      const old = openDatabase(dataDir);
      try {
        old.exec(`${V10_STATE}
          INSERT INTO sessions (id,title,document_id,file_name,file_type,file_size,total_pages,created_at,updated_at,last_used_at)
            VALUES ('idle','A','a','a.pdf','pdf',1,1,1,1,1), ('changed','B','b','b.pdf','pdf',1,1,1,1,1);
          INSERT INTO memory_jobs (kind,user_id,job_key,source_session_id,status,last_outcome,last_success_fingerprint,
            started_at,finished_at,created_at,updated_at) SELECT 'phase1','nw-user-1',id,id,'succeeded','succeeded_no_output',
            'legacy-fingerprint','2020-01-01T00:00:00Z','2020-01-01T00:01:00Z','1','1' FROM sessions;
          INSERT INTO chat_messages (session_id,role,content,status,created_at)
            SELECT 'idle','user','{"text":"已处理"}','done',1 FROM json_each('[1,2,3,4,5,6,7,8,9,10,11,12]');
          INSERT INTO chat_messages (session_id,role,content,status,created_at) VALUES
            ('changed','user','{"text":"已处理"}','done',1577836799999),
            ('changed','assistant','{"text":"同秒新写入"}','done',1577836800010);
          DROP TABLE translations;
          CREATE TABLE translations (session_id TEXT, page_number INTEGER, target_language TEXT,
            source_hash TEXT, content TEXT, updated_at INTEGER, PRIMARY KEY(session_id,page_number,target_language));
          INSERT INTO translations VALUES ('idle',1,'en','saved-hash','["translation"]',10);`);
      } finally { old.close(); }
      const db = openDatabase(dataDir);
      try {
        expect(db.all('SELECT job_key,last_success_cursor FROM memory_jobs ORDER BY job_key')).toEqual([
          { job_key: 'changed', last_success_cursor: 13 }, { job_key: 'idle', last_success_cursor: 12 },
        ]);
        expect(scanEligibleSessions(db, 'nw-user-1')).toEqual(['changed']);
        expect(db.get('SELECT fragment,source_hash,content FROM translations'))
          .toEqual({ fragment: 0, source_hash: 'saved-hash', content: '["translation"]' });
      } finally { db.close(); }
    } finally { rmSync(dataDir, { recursive: true, force: true }); }
  });

  it('separates automatic and tool slot replacements from older support without discarding provenance', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'acelearn-slot-upgrade-'));
    try {
      const old = openDatabase(dataDir);
      try {
        old.exec(V10_STATE);
        for (const id of ['pipeline', 'agent', 'ambiguous', 'reinforced']) {
          const before = { content: '旧值', source_event_ids: ['tool_call:past'], active_source_memory_output_ids: ['a'] };
          const after = { content: id === 'reinforced' ? '旧值' : '新值',
            source_event_ids: [...before.source_event_ids, id === 'agent' ? 'tool_call:new' : 'chat_message:1'],
            active_source_memory_output_ids: ['pipeline', 'reinforced'].includes(id) ? ['a', 'b'] : ['a'] };
          old.run(`INSERT INTO memory_audit_logs (id,user_id,action,object_type,object_id,before_state,after_state,created_at)
            VALUES (?, 'u', 'slot_profile_fact', 'user_profile_facts', ?, ?, ?, '1')`, [id, id, before, after]);
          const active = id === 'pipeline' ? ['a', 'b', 'later'] : after.active_source_memory_output_ids;
          old.run(`INSERT INTO profile_facts (id,user_id,fact_type,content,source_event_ids,memory_pipeline_managed,
            source_memory_output_ids,active_source_memory_output_ids,created_at,updated_at)
            VALUES (?, 'u','language',?,?,1,?,?,'1','1')`, [id, after.content, after.source_event_ids, active, active]);
        }
        for (const id of ['renewed', 'reactivated', 'withdrawn']) {
          const before = { content: '中文', status: 'active', source_event_ids: [], active_source_memory_output_ids: ['a'] };
          const next = { ...before, content: '英文', active_source_memory_output_ids: ['a', 'b'] };
          const audit = (action: string, from: object, to: object) => old.run(`INSERT INTO memory_audit_logs
            (id,user_id,action,object_type,object_id,before_state,after_state,created_at)
            VALUES (?, 'u', ?, 'user_profile_facts', ?, ?, ?, '1')`, [randomUUID(), action, id, from, to]);
          audit('slot_profile_fact', before, next);
          if (id === 'renewed') {
            audit('memory_merge', { ...next, active_source_memory_output_ids: [] }, { ...next, active_source_memory_output_ids: ['a'] });
          } else if (id === 'reactivated') {
            const inactive = { ...next, status: 'deprecated', active_source_memory_output_ids: ['a'] };
            audit('slot_profile_fact', inactive, { ...inactive, status: 'active', source_event_ids: ['tool_call:restore'] });
          }
          old.run(`INSERT INTO profile_facts (id,user_id,fact_type,content,memory_pipeline_managed,
            source_memory_output_ids,active_source_memory_output_ids,created_at,updated_at)
            VALUES (?, 'u','language_preference','英文',1,'["a","b"]','["a"]','1','1')`, [id]);
        }
      } finally { old.close(); }
      const db = openDatabase(dataDir);
      try {
        const read = (id: string) => db.get(`SELECT memory_pipeline_managed AS managed, active_source_memory_output_ids AS active,
          source_memory_output_ids AS historical FROM profile_facts WHERE id = ?`, [id]);
        expect(read('pipeline')).toEqual({ managed: 1, active: '["b","later"]', historical: '["a","b","later"]' });
        expect(read('agent')).toEqual({ managed: 0, active: '[]', historical: '["a"]' });
        expect(read('ambiguous')).toEqual({ managed: 1, active: '["a"]', historical: '["a"]' });
        expect(read('reinforced')).toEqual({ managed: 1, active: '["a","b"]', historical: '["a","b"]' });
        expect(read('renewed')).toEqual({ managed: 1, active: '["a"]', historical: '["a","b"]' });
        expect(read('reactivated')).toEqual({ managed: 0, active: '[]', historical: '["a","b"]' });
        expect(db.all(`SELECT id,status,injectable FROM profile_facts WHERE id IN ('renewed','reactivated','withdrawn') ORDER BY id`))
          .toEqual([{ id: 'reactivated', status: 'active', injectable: 1 }, { id: 'renewed', status: 'active', injectable: 1 },
            { id: 'withdrawn', status: 'outdated', injectable: 0 }]);
      } finally { db.close(); }
    } finally { rmSync(dataDir, { recursive: true, force: true }); }
  });

  it('upgrades v10 job progress, manual decisions and duplicate message sequences without dropping evidence', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'acelearn-memory-migration-'));
    try {
      const old = openDatabase(dataDir);
      try {
        old.exec(`${V10_STATE}
          INSERT INTO sessions (id,title,document_id,file_name,file_type,file_size,total_pages,created_at,updated_at,last_used_at)
            VALUES ('s','Title','d','a.pdf','pdf',1,1,1,1,1);
          INSERT INTO messages (id,session_id,sequence,role,page_number,kind,content,status,request_id,updated_at) VALUES
            ('a','s',1,'user',1,'explain','A','completed','one',1), ('b','s',1,'user',1,'explain','B','completed','two',1);
          INSERT INTO memory_jobs (kind,user_id,job_key,source_session_id,status,created_at,updated_at) VALUES
            ('phase1','u','s','s','succeeded','1','1'), ('phase1','u','old','old','pending','1','1'),
            ('phase2','u','u',NULL,'exhausted','1','1');
          INSERT INTO session_memory_outputs (id,user_id,source_session_id,source_cursor,source_fingerprint,source_updated_at,outcome,generated_at)
            VALUES ('out','u','s',43,'fp','1','success','1');
          INSERT INTO consolidation_runs (id,user_id,status,ownership_token,selection_fingerprint,created_at,completed_at) VALUES
            ('r1','u','succeeded','token','prev','1','2'), ('r2','u','failed','token','failed-set','2','3');
          INSERT INTO profile_facts (id,user_id,fact_type,content,memory_pipeline_managed,created_at,updated_at) VALUES
            ('f','u','language','zh',1,'1','1'), ('g','u','language','en',1,'1','1');
          INSERT INTO memory_audit_logs (id,user_id,action,object_type,object_id,after_state,created_at) VALUES
            ('a','u','manage_profile_slot','user_profile_facts','f','{"changed":["status"],"status":"outdated"}','1'),
            ('b','u','manage_profile_slot','user_profile_facts','f','{"changed":["confidence"],"status":"active"}','1'),
            ('c','u','manage_profile_slot','user_profile_facts','g','{"changed":["status"],"status":"outdated"}','1'),
            ('d','u','manage_profile_slot','user_profile_facts','g','{"changed":["status"],"status":"active"}','1'),
            ('e','u','edit_profile_slot','user_profile_facts','g','{"content":"en"}','1');`);
      } finally { old.close(); }
      const db = openDatabase(dataDir);
      try {
        expect(db.all('SELECT content, sequence FROM messages ORDER BY sequence')).toEqual([{ content: 'A', sequence: 0 }, { content: 'B', sequence: 1 }]);
        expect(db.all("SELECT last_success_cursor FROM memory_jobs WHERE kind='phase1'")).toEqual([{ last_success_cursor: 43 }]);
        expect(db.get("SELECT input_fingerprint,last_success_at FROM memory_jobs WHERE kind='phase2'"))
          .toEqual({ input_fingerprint: 'failed-set', last_success_at: '2' });
        expect(db.get("SELECT status,user_disabled,injectable FROM profile_facts WHERE id='f'"))
          .toEqual({ status: 'outdated', user_disabled: 1, injectable: 0 });
        expect(db.get("SELECT status,user_disabled,memory_pipeline_managed FROM profile_facts WHERE id='g'"))
          .toEqual({ status: 'active', user_disabled: 0, memory_pipeline_managed: 0 });
        db.run("DELETE FROM sessions WHERE id='s'");
        expect(db.all('SELECT kind FROM memory_jobs')).toEqual([{ kind: 'phase2' }]);
        expect(db.get('SELECT id FROM session_memory_outputs')).toEqual({ id: 'out' });
      } finally { db.close(); }
    } finally { rmSync(dataDir, { recursive: true, force: true }); }
  });

  it('upgrades a v1 database to the current schema without touching existing rows', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'deckrush-migration-'));
    try {
      const legacy = new DatabaseSync(join(dataDir, 'deckrush.db'));
      legacy.exec(`
        ${SESSIONS_TABLE}
        ${MODEL_CONTEXT_TABLES}
        CREATE TABLE messages (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          sequence INTEGER NOT NULL,
          role TEXT NOT NULL,
          page_number INTEGER NOT NULL,
          kind TEXT NOT NULL,
          content TEXT NOT NULL,
          quotes_json TEXT,
          status TEXT NOT NULL,
          error TEXT,
          request_id TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
        ${LEGACY_SETTINGS_TABLE}
        PRAGMA user_version = 1;
        INSERT INTO messages (id, session_id, sequence, role, page_number, kind, content, status, request_id, updated_at)
        VALUES ('old-message', 'session-1', 0, 'user', 1, 'question', '旧消息', 'completed', 'old-request', 1);
      `);
      legacy.close();

      const db = openDatabase(dataDir);
      try {
        expect(db.get<{ user_version: number }>('PRAGMA user_version')?.user_version).toBe(12);
        expect(db.get<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'profile_facts'")?.name)
          .toBe('profile_facts');
        expect(db.get<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'translations'")?.name)
          .toBe('translations');
        expect(db.get<{ id: string; reasoning: string | null; attachments_json: string | null; tools_json: string | null }>(
          'SELECT id, reasoning, attachments_json, tools_json FROM messages',
        )).toEqual({ id: 'old-message', reasoning: null, attachments_json: null, tools_json: null });
        db.run("UPDATE messages SET reasoning = '旧思考' WHERE id = 'old-message'");
        expect(db.get<{ reasoning: string }>("SELECT reasoning FROM messages WHERE id = 'old-message'")?.reasoning).toBe('旧思考');
        expect(db.get<{ sidebar_pinned: number; translation_json: string | null }>(
          'SELECT sidebar_pinned, translation_json FROM learning_settings WHERE id = 1',
        )).toEqual({ sidebar_pinned: 0, translation_json: null });
      } finally {
        db.close();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('adds the translation cache to a v3 database and deletes it with its session', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'deckrush-migration-'));
    try {
      const legacy = new DatabaseSync(join(dataDir, 'deckrush.db'));
      legacy.exec(`
        ${SESSIONS_TABLE}
        ${MESSAGES_TABLE}
        ${MODEL_CONTEXT_TABLES}
        ${LEGACY_SETTINGS_TABLE}
        PRAGMA user_version = 3;
      `);
      legacy.close();

      const db = openDatabase(dataDir);
      try {
        expect(db.get<{ user_version: number }>('PRAGMA user_version')?.user_version).toBe(12);
        expect(db.get<{ title: string }>("SELECT title FROM sessions WHERE id = 'session-1'")?.title).toBe('旧会话');
        expect(db.get<{ sidebar_pinned: number; chat_panel_json: string; translation_json: string | null }>(
          'SELECT sidebar_pinned, chat_panel_json, translation_json FROM learning_settings WHERE id = 1',
        )).toEqual({ sidebar_pinned: 0, chat_panel_json: '{"collapsed":true,"width":512}', translation_json: null });

        db.run(
          `INSERT INTO translations (session_id, page_number, target_language, source_hash, content, updated_at)
           VALUES ('session-1', 1, 'en', 'hash', '["Page"]', 4)`,
        );
        expect(db.get<{ count: number }>('SELECT COUNT(*) AS count FROM translations')?.count).toBe(1);
        db.run("DELETE FROM sessions WHERE id = 'session-1'");
        expect(db.get<{ count: number }>('SELECT COUNT(*) AS count FROM translations')?.count).toBe(0);
      } finally {
        db.close();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('adds screenshot references and the screenshot table to a v4 database and deletes screenshots with their session', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'deckrush-migration-'));
    try {
      const legacy = new DatabaseSync(join(dataDir, 'deckrush.db'));
      legacy.exec(`
        ${SESSIONS_TABLE}
        ${MESSAGES_TABLE}
        ${LEGACY_SETTINGS_TABLE}
        ALTER TABLE learning_settings ADD COLUMN translation_json TEXT;
        ${MODEL_CONTEXT_TABLES}
        INSERT INTO messages (id, session_id, sequence, role, page_number, kind, content, status, request_id, updated_at)
        VALUES ('message-1', 'session-1', 0, 'user', 1, 'question', '旧问题', 'completed', 'request-1', 1);
        PRAGMA user_version = 4;
      `);
      legacy.close();

      const db = openDatabase(dataDir);
      try {
        expect(db.get<{ user_version: number }>('PRAGMA user_version')?.user_version).toBe(12);
        expect(db.get<{ content: string; attachments_json: string | null }>("SELECT content, attachments_json FROM messages WHERE id = 'message-1'"))
          .toEqual({ content: '旧问题', attachments_json: null });
        db.run("INSERT INTO attachments (id, session_id, media_type, byte_size, created_at) VALUES ('shot-1', 'session-1', 'image/png', 10, 5)");
        db.run("DELETE FROM sessions WHERE id = 'session-1'");
        expect(db.get<{ count: number }>('SELECT COUNT(*) AS count FROM attachments')?.count).toBe(0);
      } finally {
        db.close();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('moves a v5 session\'s questions, model context and checkpoint into its first conversation; explanations stay shared', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'deckrush-migration-'));
    try {
      const legacy = new DatabaseSync(join(dataDir, 'deckrush.db'));
      legacy.exec(`
        ${SESSIONS_TABLE}
        ${MESSAGES_TABLE}
        ALTER TABLE messages ADD COLUMN attachments_json TEXT;
        ${LEGACY_SETTINGS_TABLE}
        ALTER TABLE learning_settings ADD COLUMN translation_json TEXT;
        ${MODEL_CONTEXT_TABLES}
        INSERT INTO messages (id, session_id, sequence, role, page_number, kind, content, status, request_id, updated_at)
        VALUES ('question-1', 'session-1', 0, 'user', 1, 'question', '旧问题', 'completed', 'request-1', 1),
               ('explain-1', 'session-1', 1, 'assistant', 1, 'explain', '旧讲解', 'completed', 'request-2', 1);
        INSERT INTO chat_messages (session_id, role, content, status, created_at)
        VALUES ('session-1', 'user', '{"text":"旧问题","kind":"question","page":1,"request_id":"request-1"}', 'done', 1),
               ('session-1', 'assistant', '{"text":"旧讲解","kind":"explain","page":1,"request_id":"request-2"}', 'done', 1),
               ('session-1', 'user', '纯文本老数据', 'done', 1);
        INSERT INTO context_checkpoints (session_id, version, checkpoint_text, covered_from_message_id, covered_through_message_id,
          source_message_count, source_hash, token_estimator_version, created_at, updated_at)
        VALUES ('session-1', 3, '旧检查点', 1, 2, 2, 'hash', 'utf8-v1', 1, 2);
        PRAGMA user_version = 5;
      `);
      legacy.close();

      const db = openDatabase(dataDir);
      try {
        expect(db.get<{ user_version: number }>('PRAGMA user_version')?.user_version).toBe(12);
        expect(db.all('SELECT id, session_id, position, created_at FROM conversations')).toEqual([
          { id: 'session-1', session_id: 'session-1', position: 0, created_at: 1 },
        ]);
        expect(db.all('SELECT id, conversation_id FROM messages ORDER BY sequence')).toEqual([
          { id: 'question-1', conversation_id: 'session-1' }, { id: 'explain-1', conversation_id: null },
        ]);
        expect(db.all<{ conversation_id: string | null }>('SELECT conversation_id FROM chat_messages ORDER BY id').map(row => row.conversation_id))
          .toEqual(['session-1', null, 'session-1']);
        expect(db.get('SELECT conversation_id, session_id, version, checkpoint_text, covered_through_message_id, source_hash FROM context_checkpoints'))
          .toEqual({
            conversation_id: 'session-1', session_id: 'session-1', version: 3, checkpoint_text: '旧检查点',
            covered_through_message_id: 2, source_hash: 'hash',
          });

        db.run("DELETE FROM sessions WHERE id = 'session-1'");
        for (const table of ['conversations', 'messages', 'chat_messages', 'context_checkpoints']) {
          expect(db.get<{ count: number }>(`SELECT COUNT(*) AS count FROM ${table}`)?.count).toBe(0);
        }
      } finally {
        db.close();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('adds the courseware path and the last open session to a v6 database; existing sessions keep their copies', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'deckrush-migration-'));
    try {
      const legacy = new DatabaseSync(join(dataDir, 'deckrush.db'));
      legacy.exec(`
        ${SESSIONS_TABLE}
        ${MESSAGES_TABLE}
        ALTER TABLE messages ADD COLUMN conversation_id TEXT;
        ALTER TABLE messages ADD COLUMN attachments_json TEXT;
        CREATE TABLE conversations (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          position INTEGER NOT NULL,
          created_at INTEGER NOT NULL
        );
        INSERT INTO conversations (id, session_id, position, created_at) VALUES ('session-1', 'session-1', 0, 1);
        ${LEGACY_SETTINGS_TABLE}
        ALTER TABLE learning_settings ADD COLUMN translation_json TEXT;
        PRAGMA user_version = 6;
      `);
      legacy.close();

      const db = openDatabase(dataDir);
      try {
        expect(db.get<{ user_version: number }>('PRAGMA user_version')?.user_version).toBe(12);
        expect(db.get('SELECT id, file_name, file_path FROM sessions')).toEqual({ id: 'session-1', file_name: '旧课件.pdf', file_path: null });
        expect(db.get('SELECT sidebar_pinned, chat_panel_json, last_session_id FROM learning_settings')).toEqual({
          sidebar_pinned: 0, chat_panel_json: '{"collapsed":true,"width":512}', last_session_id: null,
        });
      } finally {
        db.close();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('migrates v8 linear branches and keeps direct model history after a new UI question', () => {
    const session = randomUUID(), document = randomUUID();
    const dataDir = mkdtempSync(join(tmpdir(), 'deckrush-migration-'));
    try {
      const legacy = new DatabaseSync(join(dataDir, 'deckrush.db'));
      legacy.exec(`
        ${SESSIONS_TABLE}
        ${LEGACY_SETTINGS_TABLE}
        CREATE TABLE conversations (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          position INTEGER NOT NULL,
          created_at INTEGER NOT NULL
        );
        INSERT INTO conversations (id, session_id, position, created_at) VALUES ('session-1', 'session-1', 0, 1);
        CREATE TABLE messages (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          conversation_id TEXT,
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
          updated_at INTEGER NOT NULL
        );
        INSERT INTO messages (id, session_id, conversation_id, sequence, role, page_number, kind, content, status, request_id, updated_at)
        VALUES ('q1-user', 'session-1', 'session-1', 0, 'user', 1, 'question', '问题一', 'completed', 'q1', 1),
               ('q1-answer', 'session-1', 'session-1', 1, 'assistant', 1, 'question', '回答一', 'completed', 'q1', 1),
               ('q2-user', 'session-1', 'session-1', 2, 'user', 1, 'question', '问题二', 'completed', 'q2', 2),
               ('q2-answer', 'session-1', 'session-1', 3, 'assistant', 1, 'question', '回答二', 'completed', 'q2', 2),
               ('explain', 'session-1', NULL, 4, 'assistant', 1, 'explain', '讲解', 'completed', 'e1', 3);
        ${MODEL_CONTEXT_TABLES}
        ALTER TABLE chat_messages ADD COLUMN conversation_id TEXT;
        ALTER TABLE context_checkpoints RENAME COLUMN session_id TO conversation_id;
        ALTER TABLE context_checkpoints ADD COLUMN session_id TEXT;
        INSERT INTO sessions (id,title,document_id,file_name,file_type,file_size,total_pages,created_at,updated_at,last_used_at)
          VALUES ('${session}','旧课件','${document}','a.pdf','pdf',1,1,1,1,1);
        INSERT INTO conversations (id,session_id,position,created_at) VALUES ('${session}','${session}',0,1);
        INSERT INTO chat_messages (session_id,conversation_id,role,content,status,created_at) VALUES
          ('${session}','${session}','user','{"text":"旧直调问题","request_id":"direct"}','done',1),
          ('${session}','${session}','assistant','{"text":"旧直调回答","request_id":"direct"}','done',1);
        PRAGMA user_version = 8;
      `);
      legacy.close();

      const db = openDatabase(dataDir);
      try {
        expect(db.get<{ user_version: number }>('PRAGMA user_version')?.user_version).toBe(12);
        expect(db.all('SELECT id, parent_request_id FROM messages ORDER BY sequence')).toEqual([
          { id: 'q1-user', parent_request_id: null }, { id: 'q1-answer', parent_request_id: null },
          { id: 'q2-user', parent_request_id: 'q1' }, { id: 'q2-answer', parent_request_id: 'q1' },
          { id: 'explain', parent_request_id: null },
        ]);
        expect(db.all('SELECT id, budget_json FROM messages ORDER BY sequence').every(row => row.budget_json === null)).toBe(true);
        expect(db.get("SELECT branch_path_json FROM conversations WHERE id = 'session-1'")).toEqual({ branch_path_json: null });
        expect(db.get("SELECT content FROM messages WHERE id = 'q1-user'")).toEqual({ content: '问题一' });
        const requestId = randomUUID();
        saveMessages(db, session, [{ id: randomUUID(), documentId: document, conversationId: session, requestId,
          parentRequestId: null, sequence: 0, role: 'user', pageNumber: 1, kind: 'question', content: '界面追问', status: 'completed' }]);
        expect(readBranchPath(db, session)).toEqual([requestId]);
        const history = threadRows(db, session, session);
        expect(db.all(`SELECT json_extract(content, '$.text') AS text FROM chat_messages WHERE ${history.clause} ORDER BY id`, history.params))
          .toEqual([{ text: '旧直调问题' }, { text: '旧直调回答' }]);
      } finally {
        db.close();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('adds the tool-call record to a v7 database; existing answers keep their reasoning and have no tool calls', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'deckrush-migration-'));
    try {
      const legacy = new DatabaseSync(join(dataDir, 'deckrush.db'));
      legacy.exec(`
        ${SESSIONS_TABLE}
        ${LEGACY_SETTINGS_TABLE}
        ${MESSAGES_TABLE}
        ALTER TABLE messages ADD COLUMN conversation_id TEXT;
        ALTER TABLE messages ADD COLUMN attachments_json TEXT;
        CREATE TABLE conversations (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          position INTEGER NOT NULL,
          created_at INTEGER NOT NULL
        );
        INSERT INTO conversations (id, session_id, position, created_at) VALUES ('session-1', 'session-1', 0, 1);
        INSERT INTO messages (id, session_id, sequence, role, page_number, kind, content, reasoning, status, request_id, updated_at)
        VALUES ('answer-1', 'session-1', 0, 'assistant', 1, 'question', '旧回答', '旧思考', 'completed', 'request-1', 1);
        PRAGMA user_version = 7;
      `);
      legacy.close();

      const db = openDatabase(dataDir);
      try {
        expect(db.get<{ user_version: number }>('PRAGMA user_version')?.user_version).toBe(12);
        expect(db.get('SELECT content, reasoning, tools_json FROM messages')).toEqual({ content: '旧回答', reasoning: '旧思考', tools_json: null });
      } finally {
        db.close();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('migrates v9 sessions in their visible order and preserves saved tab placement on reopening', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'acelearn-tabs-migration-'));
    try {
      const legacy = new DatabaseSync(join(dataDir, 'deckrush.db'));
      legacy.exec(`${SESSIONS_TABLE}
        ${LEGACY_SETTINGS_TABLE}
        INSERT INTO sessions (id, title, document_id, file_name, file_type, file_size, total_pages, created_at, updated_at, last_used_at)
        VALUES ('session-2', '新会话', 'document-2', '新课件.pdf', 'pdf', 12, 3, 2, 5, 5);
        PRAGMA user_version = 9;`);
      legacy.close();
      const db = openDatabase(dataDir);
      try {
        expect(db.all('SELECT id, position FROM sessions ORDER BY position')).toEqual([
          { id: 'session-2', position: 0 }, { id: 'session-1', position: 1 },
        ]);
        expect(db.get('SELECT sidebar_pinned, sidebar_position FROM learning_settings')).toEqual({ sidebar_pinned: 0, sidebar_position: 'left' });
        db.run("UPDATE learning_settings SET sidebar_position = 'top'");
      } finally { db.close(); }
      const reopened = openDatabase(dataDir);
      try {
        expect(reopened.get('SELECT sidebar_position FROM learning_settings')).toEqual({ sidebar_position: 'top' });
        expect(reopened.all('SELECT title FROM sessions ORDER BY position')).toEqual([{ title: '新会话' }, { title: '旧会话' }]);
      } finally { reopened.close(); }
    } finally { rmSync(dataDir, { recursive: true, force: true }); }
  });
});

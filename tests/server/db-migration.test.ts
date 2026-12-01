// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '@/server/db';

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

/** 旧库逐版本升级到当前结构（v5）：补列、补表且保留已有数据。 */
describe('database migration', () => {
  it('upgrades a v1 database to the current schema without touching existing rows', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'deckrush-migration-'));
    try {
      const legacy = new DatabaseSync(join(dataDir, 'deckrush.db'));
      legacy.exec(`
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
        VALUES ('old-message', 'old-session', 0, 'user', 1, 'question', '旧消息', 'completed', 'old-request', 1);
      `);
      legacy.close();

      const db = openDatabase(dataDir);
      try {
        expect(db.get<{ user_version: number }>('PRAGMA user_version')?.user_version).toBe(5);
        expect(db.get<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'profile_facts'")?.name)
          .toBe('profile_facts');
        expect(db.get<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'translations'")?.name)
          .toBe('translations');
        expect(db.get<{ id: string; reasoning: string | null; attachments_json: string | null }>('SELECT id, reasoning, attachments_json FROM messages')).toEqual({
          id: 'old-message', reasoning: null, attachments_json: null,
        });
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
        ${LEGACY_SETTINGS_TABLE}
        PRAGMA user_version = 3;
      `);
      legacy.close();

      const db = openDatabase(dataDir);
      try {
        expect(db.get<{ user_version: number }>('PRAGMA user_version')?.user_version).toBe(5);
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
        INSERT INTO messages (id, session_id, sequence, role, page_number, kind, content, status, request_id, updated_at)
        VALUES ('message-1', 'session-1', 0, 'user', 1, 'question', '旧问题', 'completed', 'request-1', 1);
        PRAGMA user_version = 4;
      `);
      legacy.close();

      const db = openDatabase(dataDir);
      try {
        expect(db.get<{ user_version: number }>('PRAGMA user_version')?.user_version).toBe(5);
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
});

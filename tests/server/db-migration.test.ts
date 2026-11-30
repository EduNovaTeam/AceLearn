// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '@/server/db';

/** 旧 v1 库（messages 没有 reasoning 列）升级到 v2：加列且保留已有数据。 */
describe('database migration', () => {
  it('adds reasoning to v1 databases without touching existing rows', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'deckrush-migration-'));
    const file = join(dataDir, 'deckrush.db');
    try {
      const legacy = new DatabaseSync(file);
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
        PRAGMA user_version = 1;
        INSERT INTO messages (id, session_id, sequence, role, page_number, kind, content, status, request_id, updated_at)
        VALUES ('old-message', 'old-session', 0, 'user', 1, 'question', '旧消息', 'completed', 'old-request', 1);
      `);
      legacy.close();

      const db = openDatabase(dataDir);
      try {
        expect(db.get<{ user_version: number }>('PRAGMA user_version')?.user_version).toBe(3);
        expect(db.get<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'profile_facts'")?.name)
          .toBe('profile_facts');
        expect(db.get<{ id: string; reasoning: string | null }>('SELECT id, reasoning FROM messages')).toEqual({
          id: 'old-message', reasoning: null,
        });
        db.run("UPDATE messages SET reasoning = '旧思考' WHERE id = 'old-message'");
        expect(db.get<{ reasoning: string }>("SELECT reasoning FROM messages WHERE id = 'old-message'")?.reasoning).toBe('旧思考');
      } finally {
        db.close();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

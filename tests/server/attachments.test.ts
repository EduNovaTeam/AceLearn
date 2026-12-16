// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CHAT_LIMITS } from '@/lib/settings';
import { createSession, deleteConversation, newSessionInput } from '@/server/learning/store';
import { createTestServer, pdfBytes, type TestServer } from './helpers';

const PNG = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70]);

let server: TestServer;
let sessionId: string;
let documentId: string;

function newSession(): { sessionId: string; documentId: string } {
  const ids = { sessionId: randomUUID(), documentId: randomUUID() };
  createSession(server.db, server.dataDir, newSessionInput({
    id: ids.sessionId, documentId: ids.documentId, title: '课件', fileName: 'lesson.pdf', fileType: 'pdf', totalPages: 3,
  }), { content: pdfBytes() });
  return ids;
}

beforeEach(() => {
  server = createTestServer();
  ({ sessionId, documentId } = newSession());
});
afterEach(() => server.cleanup());

const attachmentsPath = (session: string) => `/api/learning/sessions/${session}/attachments`;

function upload(session: string, body: Uint8Array, type = 'image/png') {
  return server.app.request(attachmentsPath(session), {
    method: 'POST', headers: { 'content-type': type }, body: body as Uint8Array<ArrayBuffer>,
  });
}

async function uploaded(session = sessionId, body = PNG, type = 'image/png'): Promise<{ id: string; mediaType: string }> {
  const response = await upload(session, body, type);
  expect(response.status).toBe(200);
  return (await response.json() as { attachment: { id: string; mediaType: string } }).attachment;
}

const files = () => readdirSync(join(server.dataDir, 'attachments')).sort();
const errorOf = async (response: Response) => (await response.json() as { error: string }).error;

function question(overrides: Record<string, unknown> = {}) {
  return {
    id: randomUUID(), documentId, conversationId: sessionId, sequence: 0, role: 'user', pageNumber: 1, kind: 'question', content: '截图里是什么？',
    status: 'completed', requestId: randomUUID(), ...overrides,
  };
}

function putMessages(session: string, messages: unknown[]) {
  return server.app.request(`/api/learning/sessions/${session}/messages`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages }),
  });
}

describe('question screenshots', () => {
  it('stores PNG and JPEG screenshots on disk and serves them back with their type', async () => {
    const png = await uploaded();
    const jpeg = await uploaded(sessionId, JPEG, 'image/jpeg');
    expect([png.mediaType, jpeg.mediaType]).toEqual(['image/png', 'image/jpeg']);
    expect(files()).toEqual([`${png.id}.png`, `${jpeg.id}.jpg`].sort());

    const image = await server.app.request(`${attachmentsPath(sessionId)}/${png.id}`);
    expect(image.status).toBe(200);
    expect(image.headers.get('content-type')).toBe('image/png');
    expect(image.headers.get('cache-control')).toContain('immutable');
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(PNG);

    // A screenshot is only reachable through its own session.
    const other = newSession();
    expect((await server.app.request(`${attachmentsPath(other.sessionId)}/${png.id}`)).status).toBe(404);
  });

  it('rejects content that is not a PNG/JPEG, images over 2 MB and unknown sessions', async () => {
    const text = await upload(sessionId, new TextEncoder().encode('not an image'));
    expect(text.status).toBe(400);
    expect(await errorOf(text)).toBe('截图必须是 PNG 或 JPEG 图片，且不超过 2 MB。');
    expect((await upload(sessionId, PNG, 'text/plain')).status).toBe(400);
    const large = new Uint8Array(2 * 1024 * 1024 + 1);
    large.set(PNG);
    expect((await upload(sessionId, large)).status).toBe(413);
    expect((await upload(randomUUID(), PNG)).status).toBe(404);
    expect(files()).toEqual([]);
  });

  it('keeps screenshots sent with a question; removing and the start-up sweep only drop unsent ones', async () => {
    const sent = await uploaded();
    const removed = await uploaded();
    const forgotten = await uploaded();
    const ask = question({ attachments: [sent.id] });
    expect((await putMessages(sessionId, [ask])).status).toBe(200);
    const opened = await (await server.app.request(`/api/learning/sessions/${sessionId}`)).json() as { messages: unknown[] };
    expect(opened.messages).toEqual([ask]);

    const refused = await server.app.request(`${attachmentsPath(sessionId)}/${sent.id}`, { method: 'DELETE' });
    expect(refused.status).toBe(409);
    expect(await errorOf(refused)).toBe('截图已随问题发送，不能删除。');
    expect((await server.app.request(`${attachmentsPath(sessionId)}/${removed.id}`, { method: 'DELETE' })).status).toBe(200);
    expect((await server.app.request(`${attachmentsPath(sessionId)}/${removed.id}`)).status).toBe(404);
    expect(files()).toEqual([`${sent.id}.png`, `${forgotten.id}.png`].sort());

    // Start-up: the screenshot that was never sent and stray files go; the sent one stays.
    writeFileSync(join(server.dataDir, 'attachments', 'left-over.png.tmp-1'), 'partial');
    expect((await server.app.request('/api/learning/state')).status).toBe(200);
    expect(files()).toEqual([`${sent.id}.png`]);
    expect((await server.app.request(`${attachmentsPath(sessionId)}/${forgotten.id}`)).status).toBe(404);
    expect((await server.app.request(`${attachmentsPath(sessionId)}/${sent.id}`)).status).toBe(200);
  });

  it('only lets a question reference screenshots of its own session, at most the settings maximum', async () => {
    const limit = CHAT_LIMITS.screenshots.max;
    const other = newSession();
    const foreign = await uploaded(other.sessionId);
    const foreignReference = await putMessages(sessionId, [question({ attachments: [foreign.id] })]);
    expect(foreignReference.status).toBe(409);
    expect(await errorOf(foreignReference)).toBe('截图不属于当前会话。');

    const own = await Promise.all(Array.from({ length: limit + 1 }, () => uploaded()));
    expect((await putMessages(sessionId, [question({ role: 'assistant', attachments: [own[0].id] })])).status).toBe(400);
    expect((await putMessages(sessionId, [question({ kind: 'explain', attachments: [own[0].id] })])).status).toBe(400);
    expect((await putMessages(sessionId, [question({ attachments: own.map(item => item.id) })])).status).toBe(400);
    expect((await putMessages(sessionId, [question({ attachments: own.slice(0, limit).map(item => item.id) })])).status).toBe(200);
  });

  it('removes a shared screenshot only after the last conversation referencing it closes', async () => {
    const first = randomUUID(), second = randomUUID();
    const base = `/api/learning/sessions/${sessionId}/conversations`;
    for (const id of [first, second]) {
      expect((await server.app.request(base, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }),
      })).status).toBe(200);
    }
    const shared = await uploaded(), owned = await uploaded(), unsent = await uploaded();
    expect((await putMessages(sessionId, [
      question({ conversationId: first, attachments: [owned.id, shared.id] }),
      question({ conversationId: second, sequence: 1, attachments: [shared.id] }),
    ])).status).toBe(200);
    const close = (id: string) => server.app.request(`${base}/${id}`, { method: 'DELETE' });
    expect((await close(first)).status).toBe(200);
    expect(files()).toEqual([`${shared.id}.png`, `${unsent.id}.png`].sort());
    const image = await server.app.request(`${attachmentsPath(sessionId)}/${shared.id}`);
    expect(image.status).toBe(200);
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(PNG);
    expect((await server.app.request(`${attachmentsPath(sessionId)}/${shared.id}`, { method: 'DELETE' })).status).toBe(409);
    expect((await close(second)).status).toBe(200);
    expect(files()).toEqual([`${unsent.id}.png`]);
    expect((await server.app.request(`${attachmentsPath(sessionId)}/${shared.id}`)).status).toBe(404);
  });

  it('does not delete screenshot files or records when closing the conversation fails', async () => {
    const id = randomUUID();
    const base = `/api/learning/sessions/${sessionId}/conversations`;
    expect((await server.app.request(base, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }),
    })).status).toBe(200);
    const shot = await uploaded();
    expect((await putMessages(sessionId, [question({ conversationId: id, attachments: [shot.id] })])).status).toBe(200);
    server.db.exec("CREATE TRIGGER prevent_close BEFORE DELETE ON conversations BEGIN SELECT RAISE(ABORT, 'still open'); END;");
    expect(() => deleteConversation(server.db, server.dataDir, sessionId, id)).toThrow('still open');
    expect(files()).toEqual([`${shot.id}.png`]);
    expect((await server.app.request(`${attachmentsPath(sessionId)}/${shot.id}`)).status).toBe(200);
    expect((await server.app.request(`${attachmentsPath(sessionId)}/${shot.id}`, { method: 'DELETE' })).status).toBe(409);
  });

  it('deleting a session removes its screenshot files and records', async () => {
    const kept = newSession();
    const keptShot = await uploaded(kept.sessionId);
    const shot = await uploaded();
    expect((await putMessages(sessionId, [question({ attachments: [shot.id] })])).status).toBe(200);
    expect((await server.app.request(`/api/learning/sessions/${sessionId}`, { method: 'DELETE' })).status).toBe(200);
    expect(existsSync(join(server.dataDir, 'attachments', `${shot.id}.png`))).toBe(false);
    expect(files()).toEqual([`${keptShot.id}.png`]);
    expect(server.db.all('SELECT id FROM attachments')).toEqual([{ id: keptShot.id }]);
  });
});

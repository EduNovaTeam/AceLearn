// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendChatMessage } from '@/server/chat/store';
import { saveAttachment } from '@/server/learning/attachments';
import { relinkDocument } from '@/server/learning/store';
import { createTestServer, documentFile, pdfBytes, type TestServer } from './helpers';

let server: TestServer;
beforeEach(() => { server = createTestServer(); });
afterEach(() => server.cleanup());

async function upload(overrides: Record<string, unknown> = {}, content: Uint8Array = pdfBytes()) {
  const meta = {
    id: randomUUID(), documentId: randomUUID(), title: '第一课.pdf', fileName: '第一课.pdf', fileType: 'pdf', totalPages: 3,
    ...overrides,
  };
  const form = new FormData();
  form.set('session', JSON.stringify(meta));
  form.set('file', new Blob([content as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }), String(meta.fileName));
  const response = await server.app.request('/api/learning/sessions', { method: 'POST', body: form });
  return { response, meta };
}

interface OpenedBody { workspace: Record<string, unknown>; conversations: Array<{ id: string; createdAt: number }>; messages: unknown[] }

async function opened(sessionId: string): Promise<OpenedBody> {
  const response = await server.app.request(`/api/learning/sessions/${sessionId}`);
  return response.json() as Promise<OpenedBody>;
}

/** A question in the session's first conversation (it shares the session id); explanations belong to no conversation. */
function message(meta: { id: unknown; documentId: unknown }, overrides: Record<string, unknown> = {}) {
  return {
    id: randomUUID(), documentId: String(meta.documentId), sequence: 0, role: 'user', pageNumber: 1, kind: 'question', content: '本页讲什么？',
    status: 'completed', requestId: randomUUID(), ...(overrides['kind'] === 'explain' ? {} : { conversationId: String(meta.id) }), ...overrides,
  };
}

function putMessages(sessionId: unknown, messages: unknown[]) {
  return server.app.request(`/api/learning/sessions/${String(sessionId)}/messages`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages }),
  });
}

async function search(q: string) {
  const response = await server.app.request(`/api/learning/sessions/search?q=${encodeURIComponent(q)}`);
  expect(response.status).toBe(200);
  return (await response.json() as { rows: Array<Record<string, unknown>> }).rows;
}

function newConversation(sessionId: unknown, id: unknown = randomUUID()) {
  return server.app.request(`/api/learning/sessions/${String(sessionId)}/conversations`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }),
  });
}

describe('learning storage routes', () => {
  it('stores courseware uploaded without a path (browser) as a copy and returns it with workspace metadata', async () => {
    const { response, meta } = await upload();
    expect(response.status).toBe(200);
    expect((await response.json() as { session: unknown }).session).toMatchObject({ id: meta.id, title: '第一课.pdf', customTitle: false });
    expect(existsSync(documentFile(server.dataDir, String(meta.id)))).toBe(true);

    const file = await server.app.request(`/api/learning/sessions/${meta.id}/file`);
    expect(file.headers.get('content-type')).toBe('application/pdf');
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(pdfBytes());

    const body = await opened(String(meta.id));
    expect(body.workspace).toEqual({
      sessionId: meta.id, documentId: meta.documentId, fileName: '第一课.pdf', fileType: 'pdf',
      fileSize: pdfBytes().length, totalPages: 3, currentPage: 1, filePath: null, fileMissing: false,
    });
    expect(body.messages).toEqual([]);
    expect((await (await server.app.request('/api/learning/sessions')).json() as { sessions: unknown[] }).sessions).toHaveLength(1);
  });

  it('keeps tab order across generation, persists manual ordering and rejects stale or duplicate lists', async () => {
    const { meta: a } = await upload({ title: 'A' });
    const { meta: b } = await upload({ title: 'B' });
    const { meta: c } = await upload({ title: 'C' });
    const list = async () => (await (await server.app.request('/api/learning/sessions')).json() as { sessions: Array<{ id: string; used: boolean; fileType: string }> }).sessions;
    const reorder = (ids: unknown) => server.app.request('/api/learning/sessions/order', {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids }),
    });
    expect((await list()).map(item => item.id)).toEqual([a.id, b.id, c.id]);
    expect((await reorder([c.id, a.id, b.id])).status).toBe(200);
    await putMessages(a.id, [message(a)]);
    expect((await list()).map(item => [item.id, item.used, item.fileType])).toEqual([
      [c.id, false, 'pdf'], [a.id, true, 'pdf'], [b.id, false, 'pdf'],
    ]);
    expect((await reorder([a.id, a.id, c.id])).status).toBe(400);
    expect((await reorder([a.id, b.id])).status).toBe(409);
    expect((await reorder([a.id, b.id, randomUUID()])).status).toBe(409);
    expect((await reorder(['invalid'])).status).toBe(400);
    expect((await list()).map(item => item.id)).toEqual([c.id, a.id, b.id]);
    await server.app.request(`/api/learning/sessions/${c.id}`, { method: 'DELETE' });
    const { meta: d } = await upload({ title: 'D' });
    expect((await list()).map(item => item.id)).toEqual([a.id, b.id, d.id]);
  });

  it('records the courseware path without copying it; a missing file keeps the session and can be chosen again', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'deckrush-courseware-'));
    const json = { 'content-type': 'application/json' };
    const create = (body: unknown) => server.app.request('/api/learning/sessions', { method: 'POST', headers: json, body: JSON.stringify(body) });
    const relink = (sessionId: unknown, body: unknown) => server.app.request(`/api/learning/sessions/${String(sessionId)}/file`, {
      method: 'PUT', headers: json, body: JSON.stringify(body),
    });
    const fresh = () => ({ id: randomUUID(), documentId: randomUUID(), title: '讲义.pdf', fileName: '讲义.pdf', fileType: 'pdf', totalPages: 3 });
    try {
      const original = join(folder, '讲义.pdf');
      writeFileSync(original, pdfBytes('original'));
      const meta = fresh();
      expect((await create({ session: meta, filePath: original })).status).toBe(200);
      expect(existsSync(documentFile(server.dataDir, meta.id))).toBe(false);
      expect((await opened(meta.id)).workspace).toMatchObject({ filePath: original, fileMissing: false, fileSize: pdfBytes('original').length });
      const file = await server.app.request(`/api/learning/sessions/${meta.id}/file`);
      expect(new Uint8Array(await file.arrayBuffer())).toEqual(pdfBytes('original'));
      // The same file opens as another session.
      expect((await create({ session: fresh(), filePath: original })).status).toBe(200);

      // A relative path, a path that does not exist and a file of another type are refused.
      expect((await create({ session: fresh(), filePath: '讲义.pdf' })).status).toBe(400);
      const gone = await create({ session: fresh(), filePath: join(folder, 'none.pdf') });
      expect(gone.status).toBe(400);
      expect((await gone.json() as { error: string }).error).toBe('找不到课件文件，它可能已被移动、改名或删除。');
      writeFileSync(join(folder, 'notes.pdf'), 'plain text');
      expect((await create({ session: fresh(), filePath: join(folder, 'notes.pdf') })).status).toBe(400);

      // The file moves away: the session still opens, the file reports 410 until another file is chosen.
      const moved = join(folder, '改名.pdf');
      writeFileSync(moved, pdfBytes('moved'));
      rmSync(original);
      expect((await opened(meta.id)).workspace).toMatchObject({ filePath: original, fileMissing: true });
      const missing = await server.app.request(`/api/learning/sessions/${meta.id}/file`);
      expect(missing.status).toBe(410);
      expect((await relink(meta.id, { filePath: join(folder, 'notes.pdf') })).status).toBe(400);
      const relinked = await relink(meta.id, { filePath: moved });
      expect(relinked.status).toBe(200);
      expect((await relinked.json() as { workspace: unknown }).workspace).toMatchObject({ filePath: moved, fileMissing: false });
      expect(new Uint8Array(await (await server.app.request(`/api/learning/sessions/${meta.id}/file`)).arrayBuffer())).toEqual(pdfBytes('moved'));

      // A changed page count is stored; the reading position stays within it.
      await server.app.request(`/api/learning/sessions/${meta.id}/position`, {
        method: 'PUT', headers: json, body: JSON.stringify({ documentId: meta.documentId, currentPage: 3 }),
      });
      const pages = (totalPages: unknown) => server.app.request(`/api/learning/sessions/${meta.id}/pages`, {
        method: 'PUT', headers: json, body: JSON.stringify({ totalPages }),
      });
      expect((await pages(0)).status).toBe(400);
      expect((await pages(2)).status).toBe(200);
      expect((await opened(meta.id)).workspace).toMatchObject({ totalPages: 2, currentPage: 2 });

      // Deleting the session never touches the user's file.
      expect((await server.app.request(`/api/learning/sessions/${meta.id}`, { method: 'DELETE' })).status).toBe(200);
      expect(readFileSync(moved)).toEqual(Buffer.from(pdfBytes('moved')));
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('never deletes the file picked when a missing managed copy has been restored in place', async () => {
    const { meta } = await upload();
    const copy = documentFile(server.dataDir, meta.id);
    rmSync(copy);
    expect((await opened(meta.id)).workspace.fileMissing).toBe(true);
    const restored = pdfBytes('restored');
    writeFileSync(copy, restored);
    const selected = process.platform === 'win32' ? copy : join(server.dataDir, 'linked.pdf');
    if (selected !== copy) symlinkSync(copy, selected);
    const result = await server.app.request(`/api/learning/sessions/${meta.id}/file`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ filePath: selected }),
    });
    expect(result.status).toBe(200);
    expect((await opened(meta.id)).workspace).toMatchObject({ filePath: selected, fileMissing: false, fileSize: restored.length });
    expect((await server.app.request(`/api/learning/sessions/${meta.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(readFileSync(selected)).toEqual(Buffer.from(restored));
  });

  it('rolls back replacement bytes on failed commit and can relink a missing copy afterward', async () => {
    const { meta } = await upload();
    const copy = documentFile(server.dataDir, meta.id);
    const directory = join(server.dataDir, 'documents');
    const original = readdirSync(directory);
    const replacement = pdfBytes('replacement');
    server.db.exec(`
      CREATE TABLE relink_guard (parent TEXT REFERENCES sessions(id) DEFERRABLE INITIALLY DEFERRED);
      CREATE TRIGGER reject_relink AFTER UPDATE OF file_path ON sessions
      BEGIN INSERT INTO relink_guard VALUES ('absent'); END;`);
    for (const missing of [false, true]) {
      if (missing) rmSync(copy);
      expect(() => relinkDocument(server.db, server.dataDir, meta.id, { content: replacement })).toThrow(/FOREIGN KEY/i);
      expect(readdirSync(directory)).toEqual(missing ? [] : original);
      expect((await opened(meta.id)).workspace).toMatchObject({ fileMissing: missing, fileSize: pdfBytes().length });
      if (!missing) expect(readFileSync(copy)).toEqual(Buffer.from(pdfBytes()));
    }
    server.db.exec('DROP TRIGGER reject_relink');
    const form = new FormData();
    form.set('file', new Blob([replacement as Uint8Array<ArrayBuffer>]), '补选.pdf');
    const response = await server.app.request(`/api/learning/sessions/${meta.id}/file`, { method: 'PUT', body: form });
    expect(response.status).toBe(200);
    expect((await opened(meta.id)).workspace).toMatchObject({ filePath: null, fileMissing: false, fileSize: replacement.length });
    expect(readFileSync(copy)).toEqual(Buffer.from(replacement));
  });

  it('leaves another session’s linked courseware untouched when the copy owner closes', async () => {
    const { meta } = await upload();
    const copy = documentFile(server.dataDir, meta.id);
    const path = process.platform === 'win32' ? copy : join(server.dataDir, 'alias.pdf');
    if (path !== copy) symlinkSync(copy, path);
    const other = { ...meta, id: randomUUID(), documentId: randomUUID() };
    const created = await server.app.request('/api/learning/sessions', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: other, filePath: path }),
    });
    expect(created.status).toBe(200);
    expect(() => relinkDocument(server.db, server.dataDir, meta.id, { content: pdfBytes('different') })).toThrow('课件路径无效。');
    expect((await server.app.request(`/api/learning/sessions/${meta.id}`, { method: 'DELETE' })).status).toBe(200);
    expect((await opened(other.id)).workspace).toMatchObject({ filePath: path, fileMissing: false });
    expect(readFileSync(copy)).toEqual(Buffer.from(pdfBytes()));
  });

  it('opens Markdown files by path and serves the images next to them', async () => {
    const root = mkdtempSync(join(tmpdir(), 'deckrush-markdown-'));
    const folder = join(root, 'course');
    mkdirSync(folder);
    try {
      const notes = join(folder, '笔记.md');
      writeFileSync(notes, '# 标题\n![图](images/图 1.png)\n');
      mkdirSync(join(folder, 'images'));
      writeFileSync(join(folder, 'images', '图 1.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      writeFileSync(join(folder, 'secret.txt'), 'not an image');
      const meta = { id: randomUUID(), documentId: randomUUID(), title: '笔记.md', fileName: '笔记.md', fileType: 'md', totalPages: 1 };
      const create = (body: unknown) => server.app.request('/api/learning/sessions', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      expect((await create({ session: meta, filePath: notes })).status).toBe(200);
      const file = await server.app.request(`/api/learning/sessions/${meta.id}/file`);
      expect(file.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
      expect(await file.text()).toBe('# 标题\n![图](images/图 1.png)\n');

      const asset = (src: string) => server.app.request(`/api/learning/sessions/${meta.id}/asset?src=${encodeURIComponent(src)}`);
      for (const src of ['images/图 1.png', 'images/%E5%9B%BE%201.png', './images/图 1.png?raw']) {
        const image = await asset(src);
        expect(image.status).toBe(200);
        expect(image.headers.get('content-type')).toBe('image/png');
      }
      // Only images, audio and video, and only files that exist.
      expect((await asset('secret.txt')).status).toBe(404);
      expect((await asset('images/none.png')).status).toBe(404);
      writeFileSync(join(root, 'outside.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      for (const src of ['../outside.png', '%2e%2e%2foutside.png', join(root, 'outside.png')]) {
        expect((await asset(src)).status).toBe(404);
      }
      if (process.platform !== 'win32') {
        symlinkSync(join(root, 'outside.png'), join(folder, 'escaped.png'));
        expect((await asset('escaped.png')).status).toBe(404);
      }

      // Audio / video can be sought: a single byte range comes back as 206 with its Content-Range.
      writeFileSync(join(folder, 'clip.mp4'), Buffer.from('0123456789'));
      const whole = await asset('clip.mp4');
      expect(whole.headers.get('content-type')).toBe('video/mp4');
      expect(whole.headers.get('accept-ranges')).toBe('bytes');
      expect(await whole.text()).toBe('0123456789');
      const ranged = (range: string) => server.app.request(`/api/learning/sessions/${meta.id}/asset?src=clip.mp4`, { headers: { range } });
      const middle = await ranged('bytes=2-5');
      expect(middle.status).toBe(206);
      expect(middle.headers.get('content-range')).toBe('bytes 2-5/10');
      expect(await middle.text()).toBe('2345');
      expect(await (await ranged('bytes=7-')).text()).toBe('789');
      expect(await (await ranged('bytes=-3')).text()).toBe('789');
      const beyond = await ranged('bytes=20-');
      expect(beyond.status).toBe(416);
      expect(beyond.headers.get('content-range')).toBe('bytes */10');

      // A binary file is not Markdown.
      writeFileSync(join(folder, 'binary.md'), Buffer.from([0x23, 0x00, 0x01]));
      expect((await create({ session: { ...meta, id: randomUUID(), documentId: randomUUID() }, filePath: join(folder, 'binary.md') })).status).toBe(400);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects content that does not match the declared type, invalid metadata and a reused session id', async () => {
    expect((await upload({}, new TextEncoder().encode('not a pdf'))).response.status).toBe(400);
    expect((await upload({ fileType: 'pptx' })).response.status).toBe(400);
    expect((await upload({ totalPages: 0 })).response.status).toBe(400);
    const nameless = await upload({ title: '   ' });
    expect(nameless.response.status).toBe(400);
    expect((await nameless.response.json() as { error: string }).error).toBe('会话名称需为 1～80 个字符。');
    const { meta } = await upload();
    expect((await upload({ id: meta.id })).response.status).toBe(409);
    expect((await (await server.app.request('/api/learning/sessions')).json() as { sessions: unknown[] }).sessions).toHaveLength(1);
  });

  it('saves messages with quotes and stops unfinished ones on start-up', async () => {
    const { meta } = await upload();
    const quote = { id: 'q1', text: '定义', kind: 'page', page: 2, start: 3, length: 2 };
    const question = message(meta, { quotes: [quote] });
    const answer = message(meta, { role: 'assistant', sequence: 1, content: '', status: 'pending', requestId: question.requestId });
    const put = (messages: unknown[]) => server.app.request(`/api/learning/sessions/${meta.id}/messages`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages }),
    });
    expect((await put([question, answer])).status).toBe(200);
    expect((await put([{ ...answer, content: '回答进行中', status: 'streaming' }])).status).toBe(200);
    expect((await put([message(meta, { pageNumber: 4 })])).status).toBe(400);

    const state = await (await server.app.request('/api/learning/state')).json() as { sessions: Array<{ id: string }> };
    expect(state.sessions.map(session => session.id)).toEqual([meta.id]);
    const body = await opened(String(meta.id));
    expect(body.messages).toEqual([
      { ...question, quotes: [quote] },
      { ...answer, content: '回答进行中', status: 'stopped' },
    ]);
  });

  it('retains long translated selection fingerprints through storage and editing alongside legacy quotes', async () => {
    const { meta } = await upload();
    const legacy = { id: 'legacy', text: 'x'.repeat(600), kind: 'page', page: 1, start: 0, length: 614, layer: 'translation' };
    const translated = { ...legacy, id: 'translated', translationHash: 'deaf123456789abc' };
    const question = message(meta, { quotes: [legacy, translated] });
    expect((await putMessages(meta.id, [question])).status).toBe(200);
    for (const invalid of ['0'.repeat(15), '0'.repeat(17), 'z'.repeat(16), 123]) {
      const altered = { ...question, quotes: [{ ...translated, translationHash: invalid }] };
      expect((await putMessages(meta.id, [altered])).status).toBe(400);
    }
    expect((await putMessages(meta.id, [{ ...question, quotes: [{ ...translated, layer: undefined }] }])).status).toBe(400);
    expect((await opened(meta.id)).messages).toEqual([question]);
    const revised = { ...translated, translationHash: '9876543210abcdef' };
    const response = await server.app.request(`/api/learning/sessions/${meta.id}/conversations/${meta.id}/questions/${question.id}/edit`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: question.content, quotes: [legacy, revised] }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ changed: true, user: { quotes: [legacy, revised] } });
    expect((await opened(meta.id)).messages).toMatchObject([question, { quotes: [legacy, revised] }, { status: 'pending' }]);
  });

  it('round-trips long DOM ranges independently of quote text and rejects unsafe offsets atomically', async () => {
    const { meta } = await upload();
    const quote = { id: 'long', text: '末段', kind: 'page', page: 1, start: 250_000, length: 300_000 };
    const edge = { ...quote, id: 'edge', start: Number.MAX_SAFE_INTEGER, length: 0 };
    const question = message(meta, { quotes: [quote, edge] });
    expect((await putMessages(meta.id, [question])).status).toBe(200);
    for (const field of ['start', 'length']) {
      for (const invalid of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
        const rejected = message(meta, { quotes: [{ ...quote, [field]: invalid }] });
        expect((await putMessages(meta.id, [message(meta, { sequence: 1 }), rejected])).status).toBe(400);
      }
    }
    expect((await putMessages(meta.id, [message(meta, { quotes: [{ ...quote, text: 'x'.repeat(601) }] })])).status).toBe(400);
    expect((await opened(meta.id)).messages).toEqual([question]);
  });

  it('saves the reading position within the courseware and rejects foreign documents or pages out of range', async () => {
    const { meta } = await upload();
    const put = (body: unknown) => server.app.request(`/api/learning/sessions/${meta.id}/position`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    expect((await put({ documentId: meta.documentId, currentPage: 3 })).status).toBe(200);
    expect((await put({ documentId: meta.documentId, currentPage: 4 })).status).toBe(400);
    expect((await put({ documentId: randomUUID(), currentPage: 2 })).status).toBe(409);
    expect((await opened(String(meta.id))).workspace.currentPage).toBe(3);
  });

  it('renames sessions within 1–80 characters and stores partial layout preferences', async () => {
    const { meta } = await upload();
    const rename = (title: unknown) => server.app.request(`/api/learning/sessions/${meta.id}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title }),
    });
    expect((await rename('x'.repeat(81))).status).toBe(400);
    expect((await (await rename('  信号学习 ')).json() as { session: unknown }).session).toMatchObject({ title: '信号学习', customTitle: true });

    const settings = (body: unknown) => server.app.request('/api/learning/settings', {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    expect((await settings({ chatPanel: { collapsed: true, width: 512.4 } })).status).toBe(200);
    expect((await settings({ sidebarPinned: false })).status).toBe(200);
    expect((await settings({ sidebarPosition: 'top' })).status).toBe(200);
    expect((await settings({ sidebarPosition: 'bottom' })).status).toBe(400);
    expect((await settings({ chatPanel: { width: 'wide' } })).status).toBe(400);
    expect((await settings({})).status).toBe(400);
    expect((await settings({ lastSessionId: 'not-a-session-id' })).status).toBe(400);
    expect((await settings({ lastSessionId: meta.id })).status).toBe(200);
    const state = await (await server.app.request('/api/learning/state')).json() as { settings: unknown };
    expect(state.settings).toEqual({
      sidebarPinned: false, sidebarPosition: 'top', explanationPanel: null, chatPanel: { collapsed: true, width: 512 }, translation: null,
      lastSessionId: meta.id,
    });
    // Back on the new-session page.
    expect((await settings({ lastSessionId: null })).status).toBe(200);
    expect((await (await server.app.request('/api/learning/state')).json() as { settings: { lastSessionId: unknown } }).settings.lastSessionId)
      .toBeNull();
  });

  it('searches session names, courseware names and message text literally', async () => {
    const { meta: signals } = await upload({ title: '信号学习', fileName: 'signals.pdf' });
    const { meta: other } = await upload({ title: '其他', fileName: 'other.pdf' });
    expect((await putMessages(other.id, [
      message(other, { content: '傅里叶变换把信号分解为 100% 的正弦分量' }),
      message(other, { sequence: 1, kind: 'explain', content: '讲解' }),
    ])).status).toBe(200);
    server.db.run('UPDATE sessions SET updated_at = CASE WHEN id = ? THEN 2 ELSE 1 END', [other.id]);
    expect((await search('信号')).map(row => [row['id'], row['matchKind']])).toEqual([[other.id, 'message'], [signals.id, 'title']]);
    expect(await search('SIGNALS')).toMatchObject([{ id: signals.id, matchKind: 'file', snippet: 'signals.pdf' }]);
    expect(await search('100%')).toMatchObject([{ id: other.id, matchKind: 'message', snippet: '傅里叶变换把信号分解为 100% 的正弦分量', messageCount: 1 }]);
    expect(await search('0%的')).toEqual([]);
    expect((await search('')).map(row => row['id'])).toEqual([other.id, signals.id]);
    server.db.run('UPDATE sessions SET updated_at = 3');
    expect((await search('信号')).map(row => row['id'])).toEqual([other.id, signals.id].sort());
  });

  it('matches the entire literal query and keeps the full match in the search snippet', async () => {
    const prefix = 'a'.repeat(200);
    const query = `${prefix}  %_\\尾`;
    const { meta: match } = await upload();
    const { meta: different } = await upload();
    expect((await putMessages(match.id, [message(match, { content: `前言\n${query}\n后记` })])).status).toBe(200);
    expect((await putMessages(different.id, [message(different, { content: `${prefix}  %_\\首` })])).status).toBe(200);
    expect(await search(query)).toMatchObject([{ id: match.id, matchKind: 'message', snippet: `前言 ${query} 后记` }]);
    expect(await search(`${query}外`)).toEqual([]);
  });

  it('round-trips reasoning text on UI messages', async () => {
    const { meta } = await upload();
    const question = message(meta, { reasoning: '先看定义，再套公式。' });
    const answer = message(meta, {
      role: 'assistant', sequence: 1, content: '因为推导成立。', reasoning: '检查边界条件。',
    });
    const put = (messages: unknown[]) => server.app.request(`/api/learning/sessions/${meta.id}/messages`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages }),
    });
    expect((await put([question, answer])).status).toBe(200);
    const body = await opened(String(meta.id));
    expect(body.messages).toEqual([
      { ...question, reasoning: '先看定义，再套公式。' },
      { ...answer, reasoning: '检查边界条件。' },
    ]);

    // 未提供 reasoning 的消息不返回该字段。
    const plain = message(meta, { sequence: 2 });
    expect((await put([plain])).status).toBe(200);
    expect((await opened(String(meta.id))).messages.at(-1)).not.toHaveProperty('reasoning');
  });

  it('round-trips the tool calls of an answer and rejects malformed ones', async () => {
    const { meta } = await upload();
    const tools = [
      { id: 'call_1', name: 'read_pages', status: 'done', after: 4, pages: [{ page: 2, ok: true }] },
      {
        id: 'call_2', name: 'web_search', status: 'done', after: 4, query: '牛顿第二定律', provider: 'bocha',
        results: [{ title: '牛顿运动定律', url: 'https://example.com/newton', site: '示例百科' }],
      },
      { id: 'call_3', name: 'web_search', status: 'failed', after: 9, query: '加速度', error: '所有搜索服务都失败了。' },
    ];
    const answer = message(meta, { role: 'assistant', content: '答案', reasoning: '先读第二页。再搜一下。', tools });
    const put = (messages: unknown[]) => server.app.request(`/api/learning/sessions/${meta.id}/messages`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages }),
    });
    expect((await put([answer])).status).toBe(200);
    expect((await opened(String(meta.id))).messages).toEqual([{ ...answer, tools }]);

    for (const bad of [
      [{ ...tools[0], status: 'unknown' }], [{ ...tools[0], after: -1 }], [{ ...tools[0], pages: [{ page: 0 }] }],
      Array.from({ length: 31 }, (_, index) => ({ ...tools[0], id: `call_${index}` })),
    ]) {
      expect((await put([{ ...answer, tools: bad }])).status).toBe(400);
    }
    // Without tool calls the field is absent.
    expect((await put([{ ...answer, tools: undefined }])).status).toBe(200);
    expect((await opened(String(meta.id))).messages[0]).not.toHaveProperty('tools');
  });

  it('deleting a session removes its courseware, messages and model context', async () => {
    const { meta: kept } = await upload();
    const { meta: removed } = await upload();
    const keptMessage = message(kept);
    for (const [meta, question] of [[kept, keptMessage], [removed, message(removed)]] as const) {
      expect((await putMessages(meta.id, [question])).status).toBe(200);
      appendChatMessage(server.db, { sessionId: meta.id, conversationId: meta.id, role: 'user', text: question.content });
      expect((await opened(meta.id)).messages).toEqual([question]);
    }
    const response = await server.app.request(`/api/learning/sessions/${removed.id}`, { method: 'DELETE' });
    expect(response.status).toBe(200);
    expect(server.db.all('SELECT id FROM sessions')).toEqual([{ id: kept.id }]);
    expect(server.db.all('SELECT id, session_id FROM messages')).toEqual([{ id: keptMessage.id, session_id: kept.id }]);
    expect(server.db.all('SELECT session_id FROM chat_messages')).toEqual([{ session_id: kept.id }]);
    expect((await opened(kept.id)).messages).toEqual([keptMessage]);
    expect(existsSync(documentFile(server.dataDir, String(removed.id)))).toBe(false);
    expect(existsSync(documentFile(server.dataDir, String(kept.id)))).toBe(true);
  });

  it('opens a session with its first conversation and adds conversations to the right', async () => {
    const { meta } = await upload();
    expect((await opened(String(meta.id))).conversations).toEqual([{ id: meta.id, createdAt: expect.any(Number) }]);
    const second = randomUUID(), third = randomUUID();
    const created = await newConversation(meta.id, second);
    expect(created.status).toBe(200);
    expect((await created.json() as { conversation: unknown }).conversation).toEqual({ id: second, createdAt: expect.any(Number) });
    expect((await newConversation(meta.id, third)).status).toBe(200);
    expect((await opened(String(meta.id))).conversations.map(item => item.id)).toEqual([meta.id, second, third]);

    expect((await newConversation(meta.id, second)).status).toBe(409);
    expect((await newConversation(meta.id, 'not-a-uuid')).status).toBe(400);
    expect((await newConversation(randomUUID())).status).toBe(404);
  });

  it('persists an exact permutation of one session’s chats without moving their messages', async () => {
    const { meta } = await upload();
    const { meta: other } = await upload();
    const id = String(meta.id), b = randomUUID(), c = randomUUID(), d = randomUUID();
    await newConversation(id, b);
    await newConversation(id, c);
    expect((await putMessages(id, [message(meta, { conversationId: b })])).status).toBe(200);
    const reorder = (ids: unknown, session = id) => server.app.request(`/api/learning/sessions/${session}/conversations/order`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids }),
    });
    expect((await reorder([b, c, id])).status).toBe(200);
    expect((await reorder([id, id, b])).status).toBe(400);
    expect((await reorder([id, b, 'bad'])).status).toBe(400);
    expect((await reorder([id, b, other.id])).status).toBe(409);
    expect((await reorder([id, b])).status).toBe(409);
    expect((await reorder([], randomUUID())).status).toBe(404);
    await newConversation(id, d);
    expect((await reorder([id, b, c])).status).toBe(409);
    const after = await opened(id);
    expect(after.conversations.map(item => item.id)).toEqual([b, c, id, d]);
    expect(after.messages).toMatchObject([{ conversationId: b, content: '本页讲什么？' }]);
    expect((await opened(String(other.id))).conversations.map(item => item.id)).toEqual([other.id]);
  });

  it('keeps every question in a conversation of its own session, and explanations in none', async () => {
    const { meta } = await upload();
    const { meta: other } = await upload();
    expect((await putMessages(meta.id, [message(meta, { conversationId: undefined })])).status).toBe(400);
    expect((await putMessages(meta.id, [message(meta, { kind: 'explain', conversationId: meta.id })])).status).toBe(400);
    const foreign = await putMessages(meta.id, [message(meta, { conversationId: other.id })]);
    expect(foreign.status).toBe(409);
    expect((await foreign.json() as { error: string }).error).toBe('对话不存在或已被关闭。');

    const question = message(meta);
    expect((await putMessages(meta.id, [question])).status).toBe(200);
    const second = randomUUID();
    await newConversation(meta.id, second);
    // A saved question cannot move to another conversation.
    expect((await putMessages(meta.id, [{ ...question, conversationId: second }])).status).toBe(409);
    expect((await opened(String(meta.id))).messages).toEqual([question]);
  });

  it('closing a conversation deletes its questions, model context and sent screenshots; the last one stays', async () => {
    const { meta } = await upload();
    const second = randomUUID();
    await newConversation(meta.id, second);
    const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
    const sent = saveAttachment(server.db, server.dataDir, String(meta.id), png);
    const unsent = saveAttachment(server.db, server.dataDir, String(meta.id), png);
    const kept = message(meta, { content: '第一个对话' });
    const explanation = message(meta, { kind: 'explain', sequence: 1, content: '讲解' });
    const closed = message(meta, { conversationId: second, sequence: 2, content: '第二个对话', attachments: [sent.id] });
    expect((await putMessages(meta.id, [kept, explanation, closed])).status).toBe(200);
    for (const conversationId of [String(meta.id), second, null]) {
      appendChatMessage(server.db, { sessionId: String(meta.id), conversationId, role: 'user', text: '上下文' });
    }
    server.db.run(
      "INSERT INTO context_checkpoints (conversation_id, session_id, token_estimator_version, created_at, updated_at) VALUES (?, ?, 'utf8-v1', 1, 1)",
      [second, meta.id],
    );

    const close = (conversationId: unknown) => server.app.request(`/api/learning/sessions/${meta.id}/conversations/${String(conversationId)}`, { method: 'DELETE' });
    expect((await close(randomUUID())).status).toBe(404);
    expect((await close(second)).status).toBe(200);
    const body = await opened(String(meta.id));
    expect(body.conversations.map(item => item.id)).toEqual([meta.id]);
    expect(body.messages).toEqual([kept, explanation]);
    const count = (sql: string) => Number(server.db.get<{ count: number }>(sql)?.count ?? 0);
    expect(count('SELECT count(*) AS count FROM chat_messages')).toBe(2);
    expect(count('SELECT count(*) AS count FROM context_checkpoints')).toBe(0);
    expect(server.db.all('SELECT id FROM attachments')).toEqual([{ id: unsent.id }]);
    expect(existsSync(join(server.dataDir, 'attachments', `${sent.id}.png`))).toBe(false);
    expect(existsSync(join(server.dataDir, 'attachments', `${unsent.id}.png`))).toBe(true);

    const last = await close(meta.id);
    expect(last.status).toBe(409);
    expect((await last.json() as { error: string }).error).toBe('会话至少要保留一个对话。');
  });
});

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTestServer } from './helpers';

function writeDocument(dir: string, name: string, content: string): string {
  const path = join(dir, name);
  writeFileSync(path, content);
  return path;
}

describe('native open queue', () => {
  it('serves an authorized document by random id, never by path', async () => {
    const server = createTestServer();
    try {
      const path = writeDocument(server.dataDir, '课件 1.pdf', '%PDF-1.7\nlesson');
      const document = server.context.nativeOpen.add(path);
      expect(document).not.toBeNull();

      const response = await server.app.request(`/api/native-open/${document?.id}`);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('application/pdf');
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      expect(response.headers.get('content-disposition')).toContain("filename*=UTF-8''");
      expect(await response.text()).toBe('%PDF-1.7\nlesson');
      // A read is not a consume: the page may fetch the bytes and still needs the entry until it acknowledges it.
      expect(server.context.nativeOpen.pending()).toHaveLength(1);
      expect((await server.app.request(`/api/native-open/${document?.id}`)).status).toBe(200);
    } finally {
      server.cleanup();
    }
  });

  it('supports HEAD, each supported extension and the .markdown spelling', async () => {
    const server = createTestServer();
    try {
      const files: Array<[string, string, string]> = [
        ['lesson.pptx', 'PK\u0003\u0004slides', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
        ['notes.docx', 'PK\u0003\u0004notes', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
        ['讲义.md', '# 标题', 'text/markdown; charset=utf-8'],
        ['讲义.markdown', '# 标题', 'text/markdown; charset=utf-8'],
      ];
      for (const [name, content, type] of files) {
        const document = server.context.nativeOpen.add(writeDocument(server.dataDir, name, content));
        const response = await server.app.request(`/api/native-open/${document?.id}`);
        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toBe(type);
      }
      const head = await server.app.request(`/api/native-open/${server.context.nativeOpen.pending()[0].id}`, { method: 'HEAD' });
      expect(head.status).toBe(200);
      expect(await head.text()).toBe('');
    } finally {
      server.cleanup();
    }
  });

  it('returns 404 for an unknown or acknowledged id and 410 when the file disappeared', async () => {
    const server = createTestServer();
    try {
      const path = writeDocument(server.dataDir, 'gone.pdf', '%PDF-1.7');
      const document = server.context.nativeOpen.add(path);
      expect(document).not.toBeNull();
      server.context.nativeOpen.acknowledge(document?.id ?? '');
      expect((await server.app.request(`/api/native-open/${document?.id}`)).status).toBe(404);
      expect((await server.app.request('/api/native-open/not-a-real-id')).status).toBe(404);

      const vanished = server.context.nativeOpen.add(writeDocument(server.dataDir, 'later.pdf', '%PDF-1.7'));
      rmSync(join(server.dataDir, 'later.pdf'));
      const response = await server.app.request(`/api/native-open/${vanished?.id}`);
      expect(response.status).toBe(410);
      expect(await response.json()).toMatchObject({ ok: false, error: '找不到课件文件，它可能已被移动、改名或删除。' });
    } finally {
      server.cleanup();
    }
  });
});

describe('native open registry', () => {
  it('keeps the same path as separate requests and releases only acknowledged ids', () => {
    const server = createTestServer();
    try {
      const path = writeDocument(server.dataDir, 'same.pdf', '%PDF-1.7');
      const first = server.context.nativeOpen.add(path);
      const second = server.context.nativeOpen.add(path);
      expect(first?.id).not.toBe(second?.id);
      expect(server.context.nativeOpen.pending()).toHaveLength(2);
      expect(server.context.nativeOpen.pending()[0].url).toBe(`/api/native-open/${first?.id}`);

      server.context.nativeOpen.acknowledge(first?.id ?? '');
      expect(server.context.nativeOpen.pending().map(item => item.id)).toEqual([second?.id]);
      server.context.nativeOpen.acknowledge('missing-id');
      expect(server.context.nativeOpen.pending()).toHaveLength(1);
    } finally {
      server.cleanup();
    }
  });

  it('rejects directories, unsupported extensions and missing files', () => {
    const server = createTestServer();
    try {
      mkdirSync(join(server.dataDir, 'folder.pdf'));
      expect(server.context.nativeOpen.add(join(server.dataDir, 'folder.pdf'))).toBeNull();
      expect(server.context.nativeOpen.add(join(server.dataDir, 'notes.txt'))).toBeNull();
      expect(server.context.nativeOpen.add(join(server.dataDir, 'missing.md'))).toBeNull();
      expect(server.context.nativeOpen.add('')).toBeNull();
      expect(server.context.nativeOpen.size).toBe(0);
    } finally {
      server.cleanup();
    }
  });
});

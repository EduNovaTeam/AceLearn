import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { documentArguments, resolveDocumentPath, secondInstanceDocuments } from '@/main/native-open';
import { NativeOpenRegistry } from '@/server/native-open';

const folders: string[] = [];

function folder(): string {
  const created = mkdtempSync(join(tmpdir(), 'acelearn-native-open-'));
  folders.push(created);
  return created;
}

function document(dir: string, name: string, content = 'document'): string {
  const path = join(dir, name);
  writeFileSync(path, content);
  return path;
}

afterEach(() => {
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('documentArguments', () => {
  it('reads a packaged cold-start argument and ignores Chromium switches and their values', () => {
    const dir = folder();
    const file = document(dir, '课件 1.pdf');
    expect(documentArguments([
      '/opt/AceLearn/AceLearn', '--no-sandbox', '--data-dir', join(dir, 'data'), '--inspect=9229', file,
    ], { cwd: dir })).toEqual([file]);
  });

  it('keeps files after -- even when their names start with a dash', () => {
    const dir = folder();
    const file = document(dir, '-notes.md');
    expect(documentArguments([process.execPath, '-notes.md'], { cwd: dir })).toEqual([]);
    expect(documentArguments([process.execPath, '--', '-notes.md'], { cwd: dir })).toEqual([file]);
  });

  it('keeps significant whitespace without turning an unsupported or blank path into a different file', () => {
    const dir = folder();
    document(dir, '讲义.md', 'wrong document');
    const spaced = document(dir, ' 讲义.md', 'requested document');
    const registry = new NativeOpenRegistry();
    const documents = documentArguments([process.execPath, ' 讲义.md', '讲义.md '], { cwd: dir });
    const forwarded = [process.execPath, '讲义.md', '讲义.md'];
    for (const path of secondInstanceDocuments({ documents }, forwarded, dir)) registry.add(path);
    expect(secondInstanceDocuments({ documents: [] }, forwarded, dir)).toEqual([]);
    expect(secondInstanceDocuments({}, forwarded, dir)).toEqual([join(dir, '讲义.md'), join(dir, '讲义.md')]);
    expect(registry.pending().map(item => item.path)).toEqual([spaced]);
    expect(resolveDocumentPath('   ', { cwd: dir })).toBeNull();
    expect(resolveDocumentPath('讲义.md\n', { cwd: dir })).toBeNull();
  });

  it('resolves relative paths against the second-instance working directory', () => {
    const dir = folder();
    mkdirSync(join(dir, '课件'));
    document(join(dir, '课件'), '第一章.pdf');
    expect(documentArguments([process.execPath, '课件/第一章.pdf'], { cwd: dir }))
      .toEqual([join(dir, '课件', '第一章.pdf')]);
  });

  it('decodes file:// URIs including Chinese and spaces, but rejects remote URLs', () => {
    const dir = folder();
    const file = document(dir, '课件 1.pptx');
    expect(documentArguments(['/opt/AceLearn/AceLearn', pathToFileURL(file).href], { cwd: '/' })).toEqual([file]);
    expect(resolveDocumentPath('https://example.com/a.pdf', { cwd: '/' })).toBeNull();
  });

  it('filters unsupported extensions and extensionless arguments', () => {
    const dir = folder();
    const notes = document(dir, 'notes.txt');
    expect(documentArguments(['/opt/AceLearn/AceLearn', notes, dir], { cwd: dir })).toEqual([]);
  });

  it('keeps every explicit request for the same path', () => {
    const dir = folder();
    const file = document(dir, 'lesson.docx');
    expect(documentArguments(['/opt/AceLearn/AceLearn', file, file], { cwd: dir })).toEqual([file, file]);
  });

  it('resolves Windows absolute paths and file URIs with the Windows path rules', () => {
    expect(resolveDocumentPath('C:\\Users\\me\\课件 1.pdf', { cwd: 'C:\\Users', platform: 'win32' }))
      .toBe('C:\\Users\\me\\课件 1.pdf');
    expect(resolveDocumentPath('file:///C:/Users/me/%E8%AF%BE%E4%BB%B6%201.pdf', { platform: 'win32' }))
      .toBe('C:\\Users\\me\\课件 1.pdf');
  });
});

describe('native document queue', () => {
  it('queues real supported files in argument order and leaves duplicates as separate requests', () => {
    const dir = folder();
    const pdf = document(dir, '课件 1.pdf', '%PDF-1.7');
    const markdown = document(dir, '讲义.markdown', '# notes');
    const registry = new NativeOpenRegistry();
    for (const path of documentArguments(['/opt/AceLearn/AceLearn', pdf, markdown, pdf], { cwd: dir })) registry.add(path);
    const added = registry.pending();
    expect(added).toHaveLength(3);
    expect(new Set(added.map(item => item.id)).size).toBe(3);
    expect(registry.pending().map(item => item.path)).toEqual([pdf, markdown, pdf]);
  });

  it('does not queue a missing file, a directory named like a document, or an unsupported type', () => {
    const dir = folder();
    mkdirSync(join(dir, 'chapter.pdf'));
    const registry = new NativeOpenRegistry();
    for (const path of documentArguments([
      '/opt/AceLearn/AceLearn', join(dir, 'missing.pdf'), join(dir, 'chapter.pdf'), join(dir, 'notes.txt'),
    ], { cwd: dir })) registry.add(path);
    expect(registry.pending()).toEqual([]);
    expect(registry.size).toBe(0);
  });
});

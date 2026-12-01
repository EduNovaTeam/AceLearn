import { existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { lesson } from './fixtures';
import { resetLearningData, sessionRow, uploadInput } from './support';

let folder = '';

/**
 * Stand-in for the desktop app's preload bridge (window.deckrush.filePath): every picked file is "on disk" in a
 * temporary folder under its own name, as Electron's webUtils.getPathForFile would report it.
 */
async function installPathBridge(page: Page): Promise<void> {
  await page.addInitScript((dir) => {
    Object.defineProperty(window, 'deckrush', { value: { filePath: (file: File) => `${dir}/${file.name}` } });
  }, folder);
}

test.beforeEach(async ({ page }) => {
  folder = mkdtempSync(join(tmpdir(), 'deckrush-e2e-documents-'));
  await resetLearningData(page);
  await page.request.get('http://127.0.0.1:4010/reset');
  await installPathBridge(page);
  await page.goto('/');
});

test.afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

test('the desktop app opens a file where it is; a moved file keeps the session and can be chosen again', async ({ page }) => {
  const buffer = await lesson(false, 'OnDisk');
  writeFileSync(join(folder, '磁盘课件.pdf'), buffer);
  await expect(page.getByTestId('upload-dragger')).toContainText('点击或拖动到这里打开');
  await uploadInput(page).setInputFiles({ name: '磁盘课件.pdf', mimeType: 'application/pdf', buffer });
  await expect(page).toHaveURL(/\/read\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  const sessionId = page.url().split('/').at(-1);
  const workspace = async () => (await (await page.request.get(`/api/learning/sessions/${sessionId}`)).json()).workspace;
  expect(await workspace()).toMatchObject({ filePath: join(folder, '磁盘课件.pdf'), fileMissing: false });

  // An explanation before the file moves away.
  await page.getByTestId('explanation-start').click();
  await expect(page.getByTestId('explanation-message')).toHaveAttribute('data-status', 'completed', { timeout: 15_000 });

  renameSync(join(folder, '磁盘课件.pdf'), join(folder, '改名后.pdf'));
  await page.reload();
  const missing = page.getByTestId('document-missing');
  await expect(missing).toBeVisible();
  await expect(missing).toContainText('找不到课件文件');
  await expect(page.getByTestId('document-missing-path')).toContainText(join(folder, '磁盘课件.pdf'));
  // The session's explanation and chat are still there around the missing preview.
  await expect(page.getByTestId('explanation-message')).toHaveAttribute('data-status', 'completed');
  await expect(page.getByTestId('chat-tabs')).toBeVisible();
  await expect(sessionRow(page, '磁盘课件.pdf')).toHaveClass(/active/);

  // Another type is refused; the renamed file brings the preview back.
  await page.getByTestId('document-relink-input').setInputFiles({ name: '笔记.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: Buffer.from('PK') });
  await expect(page.getByText('请选择与原课件相同类型的文件。')).toBeVisible();
  await page.getByTestId('document-relink-input').setInputFiles({ name: '改名后.pdf', mimeType: 'application/pdf', buffer });
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  await expect(missing).toHaveCount(0);
  expect(await workspace()).toMatchObject({ filePath: join(folder, '改名后.pdf'), fileMissing: false });
  await expect(page.getByTestId('explanation-message')).toHaveAttribute('data-status', 'completed');

  // Deleting the session leaves the file on disk alone.
  expect((await page.request.delete(`/api/learning/sessions/${sessionId}`, { headers: { Origin: 'http://127.0.0.1:3100' } })).ok()).toBe(true);
  expect(existsSync(join(folder, '改名后.pdf'))).toBe(true);
});

test('the same file opens as a new session every time', async ({ page }) => {
  const buffer = await lesson(false, 'Twice');
  writeFileSync(join(folder, '两次.pdf'), buffer);
  for (let round = 0; round < 2; round += 1) {
    await uploadInput(page).setInputFiles({ name: '两次.pdf', mimeType: 'application/pdf', buffer });
    await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
    await page.getByRole('button', { name: '新建会话', exact: true }).click();
    await expect(page.getByTestId('upload-dragger')).toBeVisible();
  }
  await expect(page.getByTestId('session-row').filter({ hasText: '两次.pdf' })).toHaveCount(2);
});

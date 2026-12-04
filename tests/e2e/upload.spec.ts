import { expect, test, type Page } from '@playwright/test';
import { lesson } from './fixtures';
import { resetLearningData, sessionRow, uploadDocument, uploadInput } from './support';

async function requestCount(page: Page): Promise<number> {
  const response = await page.request.get('http://127.0.0.1:4010/state');
  const state = await response.json();
  return state.requests.length;
}

test.beforeEach(async ({ page }) => {
  await resetLearningData(page);
  await page.request.get('http://127.0.0.1:4010/reset');
  await page.goto('/');
});

test('default page centres the courseware upload; the file creates one session and the route keeps it', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  // `/` 是上传页：右侧居中的「课件速读」页签 + 一个拖拽框，没有顶栏上传按钮。
  await expect(page.getByText('课件速读', { exact: true })).toBeVisible();
  await expect(page.getByTestId('upload-dragger')).toBeVisible();
  await expect(page.getByText('点击或拖动到这里打开')).toBeVisible();
  const region = (await page.locator('.content-region').boundingBox())!;
  const dialog = (await page.locator('.upload-dialog').boundingBox())!;
  expect(dialog.x + dialog.width / 2).toBeCloseTo(region.x + region.width / 2, 0);
  expect(dialog.y + dialog.height / 2).toBeCloseTo(region.y + region.height / 2, 0);

  const promotion = page.locator('.upload-promotion');
  await expect(promotion).toHaveText('使用更多更新更好的功能，试试 育星速学！');
  const link = promotion.getByRole('link', { name: '育星速学！', exact: true });
  await expect(link).toHaveAttribute('href', 'https://app.suxue.pro');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveCSS('text-decoration-line', 'underline');
  await expect(promotion).toHaveCSS('text-decoration-line', 'none');
  const colours = await promotion.evaluate(element => ({
    text: getComputedStyle(element).color,
    link: getComputedStyle(element.querySelector('a')!).color,
    theme: getComputedStyle(document.querySelector('.upload-icon')!).color,
  }));
  expect(colours.text).toBe(colours.theme);
  expect(colours.link).toBe(colours.theme);
  const card = (await page.locator('.upload-card').boundingBox())!;
  const caption = (await promotion.boundingBox())!;
  expect(caption.y).toBeGreaterThan(card.y + card.height);
  expect(caption.x + caption.width / 2).toBeCloseTo(card.x + card.width / 2, 0);

  // 不支持的文件类型给出明确提示，并且不离开默认页、不创建会话。
  await uploadInput(page).setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not courseware') });
  await expect(page.getByText('仅支持 PDF、PPT（.pptx）、Word（.docx）和 Markdown（.md）文件。')).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId('session-row')).toHaveCount(0);

  // 上传 PDF：创建会话并跳到 /read/<id>，侧栏高亮该会话。
  await uploadDocument(page, { name: '第一课.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'First') });
  const sessionUrl = page.url();
  expect(sessionUrl).toMatch(/\/read\/[0-9a-f-]{36}$/);
  await expect(sessionRow(page, '第一课.pdf')).toHaveClass(/active/);

  // 「新建会话」回到默认页（不创建空会话），会话行仍在，点行重新打开同一个会话。
  await page.getByRole('button', { name: '新建会话', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId('upload-dragger')).toBeVisible();
  await expect(sessionRow(page, '第一课.pdf')).toBeVisible();
  await sessionRow(page, '第一课.pdf').click();
  await expect(page).toHaveURL(sessionUrl);
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');

  // 刷新保持 /read/<id>，重新打开同一份课件而不是回到上传页。
  await page.reload();
  await expect(page).toHaveURL(sessionUrl);
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  await expect(sessionRow(page, '第一课.pdf')).toHaveClass(/active/);

  await expect.poll(() => requestCount(page)).toBe(0);
  expect(errors).toEqual([]);
});

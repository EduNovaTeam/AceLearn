import { expect, test, type Locator, type Page } from '@playwright/test';
import { lesson } from './fixtures';
import { resetLearningData, uploadDocument } from './support';

type Part = { type: string; text?: string; image_url?: { url: string } };
interface CaptureCall { rect: { x: number; y: number; width: number; height: number }; overlayVisible: boolean }

async function provider(page: Page): Promise<{ requests: { messages: { role: string; content: string | Part[] }[] }[] }> {
  return (await page.request.get('http://127.0.0.1:4010/state')).json();
}

/**
 * Stand-in for the desktop app's preload bridge (window.deckrush.captureRegion): answers with a solid PNG of the
 * requested size and records each request, including whether the overlay was still showing at that moment.
 * The real bridge (Electron capturePage) is covered by tests/main/capture.test.ts.
 */
async function installCaptureBridge(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const calls: unknown[] = [];
    Reflect.set(window, '__captures', calls);
    Reflect.set(window, 'deckrush', {
      async captureRegion(rect: { x: number; y: number; width: number; height: number }) {
        const overlay = document.querySelector('[data-testid="screenshot-overlay"]');
        calls.push({ rect, overlayVisible: !!overlay && getComputedStyle(overlay).opacity !== '0' });
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(rect.width);
        canvas.height = Math.round(rect.height);
        const context = canvas.getContext('2d')!;
        context.fillStyle = '#2f6bff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        const { promise, resolve, reject } = Promise.withResolvers<Blob>();
        canvas.toBlob(value => (value ? resolve(value) : reject(new Error('toBlob'))), 'image/png');
        return { mediaType: 'image/png', data: new Uint8Array(await (await promise).arrayBuffer()) };
      },
    });
  });
}

function captures(page: Page): Promise<CaptureCall[]> {
  return page.evaluate(() => {
    const calls: CaptureCall[] = Reflect.get(window, '__captures');
    return calls;
  });
}

/** Drags a frame inside the learning area, `from`/`to` relative to its top left corner. */
async function frame(page: Page, from: [number, number], to: [number, number]): Promise<{ x: number; y: number }> {
  const area = (await page.getByTestId('learning-area').boundingBox())!;
  await page.mouse.move(area.x + from[0], area.y + from[1]);
  await page.mouse.down();
  await page.mouse.move(area.x + to[0], area.y + to[1], { steps: 4 });
  await page.mouse.up();
  return { x: area.x, y: area.y };
}
const loadedWidth = (image: Locator) => image.evaluate((element: HTMLImageElement) => (element.complete ? element.naturalWidth : 0));

test.beforeEach(async ({ page }) => {
  await page.request.get('http://127.0.0.1:4010/reset');
  await resetLearningData(page);
  await installCaptureBridge(page);
  await page.goto('/');
});

test('the screenshot button frames part of the learning area and sends it with the question; it survives a refresh', async ({ page }) => {
  await uploadDocument(page, { name: '截图.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Shot') });
  const input = page.getByRole('textbox', { name: '你的问题' });
  await input.fill('截图里是什么？');

  const button = page.getByTestId('composer-capture');
  await expect(button).toBeEnabled();
  // Icon only, on the left of the input box.
  await expect(button).toHaveText('');
  expect((await button.boundingBox())!.x).toBeLessThan((await input.boundingBox())!.x);
  await button.click();
  const overlay = page.getByTestId('screenshot-overlay');
  await expect(overlay).toBeVisible();
  await expect(overlay).toContainText('按住拖动，框选要截图的区域');

  const origin = await frame(page, [100, 80], [300, 200]);
  await expect(page.getByTestId('screenshot-size')).toHaveText('200 × 120');
  await expect(page.getByTestId('screenshot-confirm')).toBeVisible();
  // Enter confirms the frame; it never sends the draft in the input box.
  await page.keyboard.press('Enter');
  await expect(overlay).toHaveCount(0);
  const [call] = await captures(page);
  expect(call.overlayVisible).toBe(false);
  expect(call.rect).toEqual({ x: origin.x + 100, y: origin.y + 80, width: 200, height: 120 });
  expect((await provider(page)).requests).toHaveLength(0);
  await expect(input).toHaveValue('截图里是什么？');

  const chip = page.getByTestId('pending-quotes').getByTestId('screenshot-chip');
  await expect(chip).toHaveCount(1);
  await expect.poll(() => loadedWidth(chip.locator('img'))).toBe(200);

  await input.press('Enter');
  await expect.poll(async () => (await provider(page)).requests.length).toBe(1);
  const user = (await provider(page)).requests[0].messages.filter(message => message.role === 'user').at(-1)!;
  const parts = typeof user.content === 'string' ? [] : user.content;
  const images = parts.filter(part => part.type === 'image_url').map(part => part.image_url!.url);
  expect(images).toHaveLength(2);
  expect(images[1]).toMatch(/^data:image\/png;base64,/);
  expect(parts.filter(part => part.type === 'text').map(part => part.text).join('\n')).toContain('【用户截图：截图 1 见图片 2】');
  await expect(chip).toHaveCount(0);

  const sent = page.locator('[data-testid="message"].user').first().getByTestId('message-screenshot');
  await expect(sent).toHaveCount(1);
  await expect(page.locator('[data-testid="message"].assistant').first()).toHaveAttribute('data-status', 'completed');

  await page.reload();
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  await expect.poll(() => loadedWidth(page.getByTestId('message-screenshot').locator('img'))).toBe(200);
});

test('Esc closes the overlay, an unsent screenshot can be removed, and the button follows the question model\'s image input', async ({ page }) => {
  await uploadDocument(page, { name: '移除截图.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Remove') });
  const button = page.getByTestId('composer-capture');

  await button.click();
  await expect(page.getByTestId('screenshot-overlay')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('screenshot-overlay')).toHaveCount(0);
  expect(await captures(page)).toEqual([]);

  // A narrow frame in the top right corner: its size label stays whole inside the learning area.
  await button.click();
  const area = (await page.getByTestId('learning-area').boundingBox())!;
  await frame(page, [area.width - 40, 1], [area.width - 1, 40]);
  const size = (await page.getByTestId('screenshot-size').boundingBox())!;
  expect(size.y).toBeGreaterThanOrEqual(area.y);
  expect(size.x).toBeGreaterThanOrEqual(area.x);
  expect(size.x + size.width).toBeLessThanOrEqual(area.x + area.width + 0.5);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('screenshot-overlay')).toHaveCount(0);

  await button.click();
  await frame(page, [120, 120], [260, 220]);
  await page.getByTestId('screenshot-confirm').click();
  const chip = page.getByTestId('screenshot-chip');
  await expect(chip).toHaveCount(1);
  const url = await chip.locator('img').getAttribute('src');
  await chip.getByRole('button', { name: '移除截图' }).click();
  await expect(chip).toHaveCount(0);
  await expect.poll(async () => (await page.request.get(url!)).status()).toBe(404);

  const origin = { Origin: new URL(page.url()).origin };
  const { settings } = await (await page.request.get('/api/settings')).json();
  try {
    const textOnly = settings.models.map((row: Record<string, unknown>) => ({ ...row, imageInput: false }));
    expect((await page.request.put('/api/settings', { data: { models: textOnly }, headers: origin })).ok()).toBe(true);
    await page.reload();
    await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
    await expect(button).toBeDisabled();
  } finally {
    expect((await page.request.put('/api/settings', { data: { models: settings.models }, headers: origin })).ok()).toBe(true);
  }
});

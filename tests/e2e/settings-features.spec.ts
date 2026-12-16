import { expect, test } from '@playwright/test';
import { closeAuxiliary, openSettings, resetLearningData, uploadDocument } from './support';

test.beforeEach(async ({ page }) => {
  await page.request.get('http://127.0.0.1:4010/reset');
  await resetLearningData(page);
  await page.request.put('/api/settings', { headers: { Origin: 'http://127.0.0.1:3100' }, data: { reading: { filterFormula: false } } });
  await page.request.put('/api/learning/settings', { headers: { Origin: 'http://127.0.0.1:3100' }, data: {
    translation: { showOriginal: true, sourceLanguage: 'auto', targetLanguage: 'zh-Hans' },
  } });
  await page.goto('/');
});

test('settings use one independent window; only overflowing panes scroll, even in short windows', async ({ page: reader }) => {
  const page = await openSettings(reader, 'reading');
  await expect(page).toHaveTitle('设置 · AceLearn');
  await expect(reader.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('sidebar-slot')).toHaveCount(0);
  await reader.getByTestId('sidebar-settings').click();
  await expect(page.getByTestId('settings-tab-reading')).toHaveAttribute('aria-current', 'page');
  expect(reader.context().pages()).toHaveLength(2);
  await page.setViewportSize({ width: 820, height: 640 });
  const body = page.getByRole('main');
  const detail = body.locator('.settings-detail');
  const tags = body.locator('.settings-tags');
  const overflow = (el: HTMLElement) => el.scrollHeight - el.clientHeight;
  await expect(page.getByTestId('settings-reading-filterFormula')).toBeVisible();
  for (const pane of [body, tags, detail]) expect(await pane.evaluate(overflow)).toBe(0);

  await page.getByTestId('settings-tab-model').click();
  await expect.poll(() => detail.evaluate(overflow)).toBeGreaterThan(0);
  expect(await body.evaluate(overflow)).toBe(0);
  await page.setViewportSize({ width: 640, height: 280 });
  await expect.poll(() => tags.evaluate(overflow)).toBeGreaterThan(0);
  const top = (await tags.boundingBox())!.y;
  await detail.evaluate(el => { el.scrollTop = el.scrollHeight; });
  expect(await detail.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  expect(await body.evaluate(overflow)).toBe(0);
  expect(await body.evaluate(el => el.scrollTop)).toBe(0);
  expect((await tags.boundingBox())!.y).toBeCloseTo(top);
  await page.getByTestId('settings-tab-memory').click();
  await expect(page.getByTestId('settings-profile-toggle')).toBeInViewport();
  await page.getByTestId('settings-tab-general').click();
  await page.locator('.language-select').click();
  const menu = page.locator('.n-base-select-menu');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(page.getByTestId('settings-tab-general')).toBeVisible();
  await closeAuxiliary(page);
  await expect(reader.getByTestId('upload-dragger')).toBeVisible();
});

test('interface text size has five stops and keeps precise values across windows without zooming courseware', async ({ page }) => {
  const headers = { Origin: new URL(page.url()).origin };
  const original = (await (await page.request.get('/api/settings')).json()).settings.uiFontSize;
  try {
    await uploadDocument(page, { name: 'Sizing.md', mimeType: 'text/markdown', buffer: Buffer.from('# Courseware\n\nA paragraph.\n\n```js\nconst a = 1\n```') });
    const documentSize = () => page.locator('.office-md').first().evaluate(el => [
      getComputedStyle(el.querySelector('p')!).fontSize, getComputedStyle(el.querySelector('pre')!).fontSize,
      el.getBoundingClientRect().width, el.getBoundingClientRect().height,
    ]);
    const initial = await documentSize();
    const zoom = page.getByTestId('document-zoom');
    const before = await zoom.innerText();
    const label = page.getByTestId('sidebar-settings');
    const input = page.getByRole('textbox', { name: '你的问题' });
    await input.fill('草稿不能被重置');
    const settings = await openSettings(page, 'personalization');
    await settings.setViewportSize({ width: 820, height: 640 });
    const slider = settings.getByRole('slider');
    const field = settings.getByTestId('settings-font-number').locator('input');
    const title = settings.getByText('界面文字大小', { exact: true });
    await expect(field).toHaveValue('14.00');
    await slider.focus();
    for (const [key, px] of [['ArrowLeft', 13], ['ArrowLeft', 12], ['ArrowRight', 13], ['ArrowRight', 14], ['ArrowRight', 15], ['ArrowRight', 16]] as const) {
      await slider.press(key);
      await expect(field).toHaveValue(px.toFixed(2));
      await expect(title).toHaveCSS('font-size', `${px}px`);
      await expect(label).toHaveCSS('font-size', `${px}px`);
      await expect(input).toHaveCSS('font-size', `${px}px`);
    }
    const rail = (await settings.getByTestId('settings-font-slider').boundingBox())!;
    await settings.mouse.move(rail.x + rail.width - 2, rail.y + rail.height / 2);
    await settings.mouse.down();
    await settings.mouse.move(rail.x + 1, rail.y + rail.height / 2, { steps: 8 });
    await settings.mouse.up();
    await expect(label).toHaveCSS('font-size', '12px');
    await field.fill('14.37');
    await field.press('Enter');
    await expect(field).toHaveValue('14.37');
    await expect(slider).toHaveAttribute('aria-valuenow', '14.37');
    await expect(label).toHaveCSS('font-size', '14.37px');
    await expect(input).toHaveCSS('font-size', '14.37px');
    await settings.screenshot({ path: 'test-results/interface-size.png', animations: 'disabled' });
    await field.fill('15.99');
    await field.blur();
    await expect(label).toHaveCSS('font-size', '15.99px');
    await settings.setViewportSize({ width: 640, height: 360 });
    expect(await settings.locator('.settings-detail').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(input).toHaveValue('草稿不能被重置');
    expect(await documentSize()).toEqual(initial);
    await expect(zoom).toHaveText(before);
    await closeAuxiliary(settings);
    await page.reload();
    await expect(label).toHaveCSS('font-size', '15.99px');
    const reopened = await openSettings(page, 'personalization');
    await expect(reopened.getByTestId('settings-font-number').locator('input')).toHaveValue('15.99');
  } finally {
    await page.request.put('/api/settings', { headers, data: { uiFontSize: original } });
  }
});

test('closing settings with an active field saves it without reopening the reader or losing its draft', async ({ page }) => {
  await uploadDocument(page, { name: '编辑设置.md', mimeType: 'text/markdown', buffer: Buffer.from('# Section\n\nText') });
  const input = page.getByRole('textbox', { name: '你的问题' });
  await input.fill('保留这段草稿');
  const url = page.url();
  const settings = await openSettings(page, 'chat');
  const limit = settings.getByTestId('settings-chat-maxQuotes').locator('input');
  const previous = Number(await limit.inputValue());
  const next = previous === 9 ? 10 : 9;
  try {
    await limit.fill(String(next));
    await closeAuxiliary(settings);
    await expect(page).toHaveURL(url);
    await expect(input).toHaveValue('保留这段草稿');
    const reopened = await openSettings(page, 'chat');
    await expect(reopened.getByTestId('settings-chat-maxQuotes').locator('input')).toHaveValue(String(next));
  } finally {
    await page.request.put('/api/settings', { headers: { Origin: new URL(url).origin }, data: { chat: { maxQuotes: previous } } });
  }
});

test('formula filter persists and turning it on restores a previously translated formula', async ({ page }) => {
  await uploadDocument(page, { name: 'formulas.md', mimeType: 'text/markdown', buffer: Buffer.from(
    '# Formula protection\n\nx²+y²=1\n\nSet $r^2$ as radius.\n\nPrice $100 for this book.\n',
  ) });
  await page.getByTestId('translate-toggle').click();
  const copy = page.getByTestId('office-translation');
  await expect(copy).toContainText('【译】x²+y²=1');
  await expect(copy.locator('.katex')).toHaveCount(1);
  const settings = await openSettings(page, 'reading');
  await expect(settings.locator('.setting-title').filter({ hasText: '翻译过滤公式' })).toBeVisible();
  await expect(settings.getByTestId('settings-beta-formula')).toHaveCount(0);
  await settings.getByTestId('settings-reading-filterFormula').click();
  await expect.poll(async () => (await (await page.request.get('/api/settings')).json()).settings.reading.filterFormula).toBe(true);
  await expect(copy).not.toContainText('【译】x²+y²=1');
  await expect(copy).toContainText('x²+y²=1');
  await expect(copy.locator('.katex')).toHaveCount(1);
  await expect(copy).toContainText('【译】Price $100 for this book.');
  await closeAuxiliary(settings);
  await page.reload();
  const reopened = await openSettings(page, 'reading');
  await expect(reopened.getByTestId('settings-reading-filterFormula')).toHaveAttribute('aria-checked', 'true');
  await reopened.screenshot({ path: 'test-results/formula-filter-enabled.png', fullPage: true });
});

test('search providers fold independently; dragging uses stable slots, Escape cancels, and only drops persist', async ({ page: reader }) => {
  const savedOrder = async (): Promise<string[]> => (await (await reader.request.get('/api/settings')).json()).settings.search.order;
  const original = await savedOrder();
  const [first, second, third, fourth, last] = original;
  const page = await openSettings(reader, 'search');
  await page.setViewportSize({ width: 820, height: 960 });
  const row = (id: string) => page.getByTestId(`settings-search-key-row-${id}`);
  const handle = (id: string) => page.getByTestId(`settings-search-drag-${id}`);
  const input = (id: string) => page.getByTestId(`settings-search-key-${id}`);
  const group = page.getByTestId('settings-search-toggle');
  const list = page.getByTestId('settings-search-order');
  const point = async (id: string, part: number) => {
    const box = (await row(id).boundingBox())!;
    return box.y + box.height * part;
  };
  try {
    await expect(group).toHaveAttribute('aria-expanded', 'true');
    await group.click();
    await expect(list).toBeHidden();
    await expect(page.getByTestId('settings-search-enabled')).toBeVisible();
    await group.click();
    await handle(second).click();
    await expect(input(second)).toBeHidden();
    await expect(input(first)).toBeVisible();
    await page.screenshot({ path: 'test-results/providers-fold.png', animations: 'disabled' });
    const start = (await handle(first).boundingBox())!;
    const x = start.x + 10, y = start.y + 8;
    const far = await point(third, 0.8), near = await point(third, 0.2);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 3);
    await expect(row(first)).not.toHaveClass(/dragging/);
    await page.mouse.move(x, far, { steps: 5 });
    await expect(row(first)).toHaveClass(/dragging/);
    await expect(row(third)).toHaveClass(/displaced/);
    await page.mouse.move(x, near, { steps: 4 });
    await expect(row(second)).toHaveClass(/displaced/);
    await expect(row(third)).not.toHaveClass(/displaced/);
    expect(await savedOrder()).toEqual(original);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(list.locator('.dragging, .displaced')).toHaveCount(0);
    await expect(input(first)).toBeVisible();
    expect(await savedOrder()).toEqual(original);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, far, { steps: 6 });
    await page.mouse.up();
    const moved = [second, third, first, fourth, last];
    await expect.poll(savedOrder).toEqual(moved);
    await expect(input(first)).toBeVisible();
    await expect(input(second)).toBeHidden();
    await page.reload();
    await page.getByTestId('settings-tab-search').click();
    await expect(list.locator('li').first()).toHaveAttribute('data-provider', second);
    await handle(second).press('Alt+ArrowDown');
    await expect.poll(savedOrder).toEqual([third, second, first, fourth, last]);
    await expect(handle(second)).toBeFocused();
    await page.setViewportSize({ width: 640, height: 360 });
    const pane = page.locator('.settings-detail');
    await handle(third).scrollIntoViewIfNeeded();
    const top = (await handle(third).boundingBox())!;
    const box = (await pane.boundingBox())!;
    const before = await pane.evaluate(el => el.scrollTop);
    await page.mouse.move(top.x + 12, top.y + 10);
    await page.mouse.down();
    await page.mouse.move(top.x + 12, box.y + box.height - 4, { steps: 4 });
    await expect.poll(() => pane.evaluate(el => el.scrollTop)).toBeGreaterThan(before);
    await expect(row(last)).toHaveClass(/displaced/);
    await page.mouse.up();
    await expect.poll(savedOrder).toEqual([second, first, fourth, last, third]);
    await expect(input(third)).toBeVisible();
    const bottom = (await handle(third).boundingBox())!;
    await page.mouse.move(bottom.x + 12, bottom.y + 10);
    await page.mouse.down();
    await page.mouse.move(bottom.x + 12, box.y + 3, { steps: 4 });
    await expect(row(second)).toHaveClass(/displaced/);
    await page.mouse.up();
    await expect.poll(savedOrder).toEqual([third, second, first, fourth, last]);
    await expect(input(third)).toBeVisible();
  } finally {
    await reader.request.put('/api/settings', { headers: { Origin: new URL(reader.url()).origin }, data: { search: { order: original } } });
  }
});

test('profile and memory chunks fold independently without affecting memory switches', async ({ page: reader }) => {
  const page = await openSettings(reader, 'memory');
  const surface = page.getByRole('main');
  await expect(surface).toHaveCSS('background-color', /^rgba\(.*0\.\d+\)$/);
  await expect(surface).toHaveCSS('backdrop-filter', /blur\([1-9]/);
  const selected = page.getByTestId('settings-tab-memory');
  await expect(selected).toHaveCSS('outline-width', '1px');
  await expect(selected).toHaveCSS('border-radius', await surface.evaluate(el => getComputedStyle(el).getPropertyValue('--nw-radius').trim()));
  await expect(selected).toHaveCSS('background-color', /^rgba\(.*0\.\d+\)$/);
  const profile = page.getByTestId('settings-profile-toggle');
  const chunks = page.getByTestId('settings-chunks-toggle');
  await expect(profile).toHaveAttribute('aria-expanded', 'true');
  await expect(chunks).toHaveAttribute('aria-expanded', 'true');
  const memoryEnabled = await page.getByTestId('settings-memory-enabled').getAttribute('aria-checked');
  await profile.click();
  await expect(page.locator('#settings-profile-content')).toBeHidden();
  await expect(page.locator('#settings-chunks-content')).toBeVisible();
  await chunks.focus();
  await chunks.press('Enter');
  await expect(page.locator('#settings-chunks-content')).toBeHidden();
  await profile.click();
  await expect(page.locator('#settings-profile-content')).toBeVisible();
  await expect(page.getByTestId('settings-memory-enabled')).toHaveAttribute('aria-checked', memoryEnabled!);
  await page.screenshot({ path: 'test-results/memory-collapse.png', fullPage: true });
});

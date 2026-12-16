import { expect, test, type Page } from '@playwright/test';
import { lesson } from './fixtures';
import { E2E_BASE_URL, resetLearningData, uploadDocument } from './support';

const PROVIDER_URL = 'http://127.0.0.1:4010';
/** Writes must come from the app's own origin (the server rejects foreign Origins). */
const SAME_ORIGIN = { Origin: E2E_BASE_URL };

/** 模型替身收到的翻译请求（每次一批）的文本块。 */
async function translationRequests(page: Page): Promise<string[][]> {
  const { requests } = await (await page.request.get(`${PROVIDER_URL}/state`)).json();
  return requests
    .filter((request: { messages: { role: string; content: string }[] }) => request.messages[0]?.content.includes?.('课件翻译引擎'))
    .map((request: { messages: { role: string; content: string }[] }) => JSON.parse(request.messages.at(-1)!.content).blocks.map((block: { text: string }) => block.text));
}

function translatedPage(page: Page, pageNumber: number) {
  return page.locator(`.pdf-page[data-page-number="${pageNumber}"] [data-testid="pdf-translation-layer"]`);
}

test.beforeEach(async ({ page }) => {
  await page.request.get(`${PROVIDER_URL}/reset`);
  await resetLearningData(page);
  const saved = await page.request.put('/api/learning/settings', { headers: SAME_ORIGIN, data: {
    translation: { showOriginal: true, sourceLanguage: 'auto', targetLanguage: 'zh-Hans' },
  } });
  expect(saved.ok()).toBe(true);
  await page.goto('/');
});

test('the bottom-right button shows the translation beside the original, then in its place, and reuses finished pages', async ({ page }) => {
  await uploadDocument(page, { name: '翻译.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Translate') });
  const toggle = page.getByTestId('translate-toggle');
  await expect(toggle).toBeEnabled();
  const single = (await page.locator('.pdf-page').first().boundingBox())!;

  // 展示原文：两列，左原件、右译文，两列加 16px 间距占原来一页的宽度。
  await toggle.click();
  await expect(page.locator('.pdf-page.is-translation')).toHaveCount(3);
  await expect(page.locator('.pdf-page.is-translation[data-page-number="1"] [data-testid="pdf-translation-layer"]'))
    .toContainText('【译】Lesson Translate - Page 1');
  const original = (await page.locator('.pdf-page:not(.is-translation)').first().boundingBox())!;
  const twin = (await page.locator('.pdf-page.is-translation').first().boundingBox())!;
  expect(original.width).toBeCloseTo((single.width - 16) / 2, 0);
  expect(twin.x).toBeCloseTo(original.x + original.width + 16, 0);
  expect(twin.y).toBeCloseTo(original.y, 0);
  // 自动判断不能仅凭汉字推断简体：交给模型决定是否保持原文。
  const sent = await translationRequests(page);
  expect(sent.find(blocks => blocks.includes('Lesson Translate - Page 1'))).toEqual([
    expect.stringContaining('课件示例'), 'Lesson Translate - Page 1', 'Definitions: x and y',
  ]);

  // 悬停展开选项：关闭「展示原文」后译文覆盖在原文位置，设置保存到服务端。
  await toggle.hover();
  await expect(page.getByTestId('translate-options')).toBeVisible();
  await page.getByTestId('translate-show-original').click();
  await expect(page.locator('.pdf-page.is-translation')).toHaveCount(0);
  await expect(page.locator('.pdf-page:not(.is-translation)[data-page-number="1"] [data-testid="pdf-translation-layer"]'))
    .toContainText('【译】Definitions: x and y');
  expect(Math.round((await page.locator('.pdf-page').first().boundingBox())!.width)).toBe(Math.round(single.width));
  // The setting is written in the background after the layout switches, so wait for it.
  await expect.poll(async () => (await (await page.request.get('/api/learning/state')).json()).settings.translation)
    .toEqual({ showOriginal: false, sourceLanguage: 'auto', targetLanguage: 'zh-Hans' });

  // 隐藏再显示：已译的页直接显示，不再请求。
  await expect(page.getByTestId('translation-state')).toHaveCount(0);
  const requested = (await translationRequests(page)).length;
  await page.mouse.move(10, 10);
  await toggle.click();
  await expect(translatedPage(page, 1)).toHaveCount(0);
  await toggle.click();
  await expect(translatedPage(page, 1)).toContainText('【译】Lesson Translate - Page 1');
  // 刷新后再打开：服务端缓存直接返回译文，模型不再被调用。
  await page.reload();
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  await page.getByTestId('translate-toggle').click();
  await expect(translatedPage(page, 1)).toContainText('【译】Lesson Translate - Page 1');
  expect((await translationRequests(page)).length).toBe(requested);
});

test('zooming over the right column keeps its page under the pointer without scaling the gap', async ({ page }) => {
  await uploadDocument(page, { name: 'anchor.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Anchor') });
  await page.getByTestId('translate-toggle').click();
  const twin = page.locator('.pdf-page.is-translation[data-page-number="1"]');
  await expect(twin.getByTestId('pdf-translation-layer')).toContainText('【译】Lesson Anchor');
  const before = (await twin.boundingBox())!;
  const x = Math.round(before.x + before.width * 0.35);
  const y = Math.round(before.y + before.height * 0.5);
  await page.mouse.move(x, y);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -600);
  await page.keyboard.up('Control');
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-zoom', '4');
  const after = (await twin.boundingBox())!;
  expect(Math.abs(after.x + (x - before.x) * after.width / before.width - x)).toBeLessThanOrEqual(1);
  expect(Math.abs(after.y + (y - before.y) * after.height / before.height - y)).toBeLessThanOrEqual(1);
});

test('text selected in the translation is quoted as the translation', async ({ page }) => {
  await uploadDocument(page, { name: '翻译引用.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Quote') });
  await page.getByTestId('translate-toggle').click();
  const block = page.locator('.pdf-page.is-translation[data-page-number="1"] .pdf-translation-text', { hasText: 'Definitions' });
  await expect(block).toBeVisible();
  const box = (await block.boundingBox())!;
  await page.mouse.move(box.x + 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  const quote = page.getByTestId('quote-selection');
  await quote.hover();
  await quote.evaluate(async element => {
    const frame = Promise.withResolvers<number>();
    requestAnimationFrame(frame.resolve);
    await frame.promise;
    await Promise.all(element.getAnimations().map(animation => animation.finished.catch(() => undefined)));
  });
  const hover = await quote.evaluate(element => ({ background: getComputedStyle(element).backgroundColor, color: getComputedStyle(element).color }));
  await quote.click();
  const translate = page.getByTestId('translate-toggle');
  await translate.hover();
  await expect(translate).toHaveCSS('background-color', hover.background);
  await expect(translate).toHaveCSS('color', hover.color);
  // 拖动从块内 2px 起，可能越过全角「【」；「译】」只出现在译文里。
  await expect(page.getByTestId('quote-chip')).toContainText('译】Definitions');
});

test('a courseware without extractable text cannot be translated', async ({ page }) => {
  await uploadDocument(page, { name: '扫描.pdf', mimeType: 'application/pdf', buffer: await lesson(true, 'Scan') });
  await expect(page.getByTestId('translate-toggle')).toBeDisabled();
  await page.getByTestId('translate-unavailable').hover();
  await expect(page.getByRole('tooltip')).toHaveText('文件中无可翻译内容');
  expect(await translationRequests(page)).toEqual([]);
});


test('keeps validated text visible after a partial result and retries only unfinished model blocks', async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(globalThis, 'Translator', { value: undefined, configurable: true }); });
  await page.reload();
  await page.request.get('http://127.0.0.1:4010/translation?mode=partial');
  await uploadDocument(page, { name: 'partial.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Partial') });
  await page.getByTestId('translate-toggle').click();
  const first = page.locator('[data-testid="translation-state"][data-page="1"]');
  await expect(first.getByTestId('translation-retry')).toBeVisible();
  await expect(translatedPage(page, 1)).toContainText('【译】Lesson Partial - Page 1');
  await expect(translatedPage(page, 1)).not.toContainText('【译】Definitions');
  await page.request.get('http://127.0.0.1:4010/translation?mode=');
  await first.getByTestId('translation-retry').click();
  await expect(translatedPage(page, 1)).toContainText('【译】Definitions');
  await expect(first).toHaveCount(0);
  const sent = await translationRequests(page);
  expect(sent.filter(batch => batch.includes('Definitions: x and y'))).toEqual([
    [expect.stringContaining('课件示例'), 'Lesson Partial - Page 1', 'Definitions: x and y'],
    [expect.stringContaining('课件示例'), 'Definitions: x and y'],
  ]);
});


test('translates Markdown headings, lists, tables and inline labels without replacing protected nodes', async ({ page }) => {
  const source = "# Translation heading\n\nRead **important text** and [the reference](https://example.org/).\n\n- First item\n  - Nested item\n\n| Input | Output |\n| --- | --- |\n| Voltage | Current |\n\n> Quoted explanation\n\nUse `x += 1` with $x^2+y^2$.\n\n```js\nconst untouched = 1\n```";
  await uploadDocument(page, { name: 'translation.md', mimeType: 'text/markdown', buffer: Buffer.from(source) });
  // Hold the request so even a fast reply leaves time to observe the moving outline.
  const release = Promise.withResolvers<void>();
  await page.route('**/sessions/*/translations', route => release.promise.then(() => route.continue()), { times: 1 });
  await page.getByTestId('translate-toggle').click();
  const control = page.getByTestId('translate-control');
  const stroke = control.locator('.doc-translate-progress rect');
  try {
    await expect(stroke).toBeVisible();
    const { gap, edges, offset } = await control.evaluate(button => {
      const line = button.querySelector('.doc-translate-progress rect')!;
      const outer = line.getBoundingClientRect();
      const inner = button.getBoundingClientRect();
      const style = getComputedStyle(line);
      return {
        gap: parseFloat(style.getPropertyValue('rx')) - parseFloat(getComputedStyle(button).borderTopLeftRadius),
        edges: [inner.left - outer.left, inner.top - outer.top, outer.right - inner.right, outer.bottom - inner.bottom],
        offset: style.strokeDashoffset,
      };
    });
    expect(gap).toBeGreaterThan(0);
    expect(edges).toEqual([gap, gap, gap, gap]);
    await expect(stroke).not.toHaveCSS('stroke-dashoffset', offset);
    await page.screenshot({ path: 'test-results/translation-loading.png' });
  } finally {
    release.resolve();
  }
  const copy = page.getByTestId('office-translation');
  await expect(copy.locator('h1')).toContainText('【译】Translation heading');
  await expect(stroke).toBeHidden();
  await expect(copy.locator('strong')).toHaveText('【译】important text');
  await expect(copy.locator('a[href="https://example.org/"]')).toHaveText('【译】the reference');
  await expect(copy.locator('li').last()).toHaveText('【译】Nested item');
  await expect(copy.locator('th').first()).toHaveText('【译】Input');
  await expect(copy.locator('td').last()).toHaveText('【译】Current');
  await expect(copy.locator('blockquote')).toContainText('【译】Quoted explanation');
  await expect(copy.locator('code').filter({ hasText: 'x += 1' })).toHaveText('x += 1');
  await expect(copy.locator('.katex')).toHaveCount(1);
  await expect(copy.locator('pre code')).toContainText('const untouched = 1');
  const sent = (await translationRequests(page)).flat().join('\n');
  expect(sent).not.toContain('x += 1');
  expect(sent).not.toContain('untouched');
  expect(sent).not.toContain('x^2+y^2');
  await page.screenshot({ path: 'test-results/markdown-translation.png', fullPage: true });
});

test('translates all 402 Markdown table cells and a 4001-character paragraph through the local server', async ({ page }) => {
  const rows = Array.from({ length: 200 }, (_, i) => `| Input ${i} | Output ${i} |`);
  const paragraph = 'a'.repeat(4001);
  const source = ['| Input | Output |', '| --- | --- |', ...rows, '', '# Extended', '', paragraph].join('\n');
  await uploadDocument(page, { name: 'dense.md', mimeType: 'text/markdown', buffer: Buffer.from(source) });
  await page.getByTestId('translate-toggle').click();
  const copy = page.getByTestId('office-translation');
  await expect(copy.locator('td').last()).toHaveText('【译】Output 199', { timeout: 15_000 });
  await expect(copy.locator('th, td')).toHaveText(['Input', 'Output', ...rows.flatMap((_, i) => [`Input ${i}`, `Output ${i}`])]
    .map(label => `【译】${label}`));
  await expect(copy.locator('section').last().locator('p')).toHaveText(`【译】${paragraph.slice(0, 3000)}【译】${paragraph.slice(3000)}`);
  await expect(page.getByTestId('translation-state')).toHaveCount(0);
  const batches = await translationRequests(page);
  expect(batches.flat().filter(text => /^(Input|Output)\b/.test(text))).toHaveLength(402);
  expect(batches.flat().filter(text => /^a+$/.test(text)).join('')).toBe(paragraph);
  expect(batches.every(batch => batch.length <= 64 && batch.join('').length <= 3000)).toBe(true);
});

test('aligns shorter and overflowing translated sections, focuses their headings and follows copy-local links', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const intro = 'This introduction has many lines of original text. '.repeat(28).trim();
  const expanded = 'An unusually long translation must remain readable. '.repeat(48).trim();
  const source = [
    '# Start', intro, '[Skip to section](#destination) [Local file](other.md)', '```js\nconst value = 42\n```',
    '# Next {#destination}', 'Brief paragraph', '# Last',
    ...Array.from({ length: 24 }, (_, index) => `Example ${index}: ${'Another example of the final section. '.repeat(10)}`),
  ].join('\n\n');
  // Give the two test translations opposite lengths, independently of the stand-in provider's prefix.
  await page.route('**/sessions/*/translations', async route => {
    const response = await route.fetch();
    const result = await response.json();
    for (const block of result.blocks) {
      if (block.text === `【译】${intro}`) block.text = '短小的介绍';
      if (block.text === '【译】Brief paragraph') block.text = expanded;
    }
    await route.fulfill({ response, json: result });
  });
  await uploadDocument(page, { name: 'aligned.md', mimeType: 'text/markdown', buffer: Buffer.from(source) });
  const original = page.locator('.office-md:not(.office-translation) > section');
  const toggle = page.getByTestId('translate-toggle');
  const sectionHeight = () => original.nth(1).evaluate((section: HTMLElement) => section.offsetHeight);
  const originalHeight = await sectionHeight();
  await toggle.click();
  await page.mouse.move(10, 10);
  const copy = page.getByTestId('office-translation');
  await expect(copy.locator('p').first()).toHaveText('短小的介绍');
  await expect(copy.locator('section').nth(1).locator('p')).toHaveText(expanded);
  await expect(page.getByTestId('translation-state')).toHaveCount(0);
  const alignmentError = () => page.getByTestId('document-preview').evaluate(host => {
    const source = host.querySelectorAll('.office-md:not(.office-translation) > section');
    const copy = host.querySelectorAll('.office-translation > section');
    return Math.max(...Array.from(source, (section, index) => {
      const left = section.getBoundingClientRect(), right = copy[index].getBoundingClientRect();
      return Math.max(Math.abs(left.top - right.top), Math.abs(left.height - right.height));
    }));
  });
  await expect.poll(alignmentError).toBeLessThan(1);
  expect(await sectionHeight()).toBeGreaterThan(originalHeight);
  await copy.locator('.code-copy-btn').click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('const value = 42\n');
  const url = page.url();
  await copy.locator('a[href="other.md"]').click();
  await copy.locator('a[href="#destination"]').click();
  const heading = copy.locator('#md-destination');
  await expect.poll(() => heading.evaluate(element => {
    const top = element.closest('.doc-preview')!.getBoundingClientRect().top;
    return Math.abs(element.getBoundingClientRect().top - top - 24);
  })).toBeLessThan(2);
  expect(page.url()).toBe(url);
  await heading.click({ position: { x: 5, y: 2 } });
  await expect(page.getByTestId('page-focus')).toHaveAttribute('data-page', '2');
  await toggle.hover();
  await page.getByTestId('translate-show-original').click();
  await expect(page.locator('.office-frame.is-hidden')).toHaveCount(1);
  await expect.poll(alignmentError).toBeLessThan(1);
  await page.mouse.move(10, 10);
  await copy.locator('h1').last().click({ position: { x: 5, y: 5 } });
  await expect(page.getByTestId('page-focus')).toHaveAttribute('data-page', '3');
  await toggle.click();
  await expect(copy).toHaveCount(0);
  await expect.poll(sectionHeight).toBe(originalHeight);
});


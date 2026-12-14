import { expect, test, type Page } from '@playwright/test';
import { lesson } from './fixtures';
import { resetLearningData, uploadDocument } from './support';

type ProviderRequest = {
  messages: { role: string; content: unknown }[];
  tools?: { function?: { name?: string; description?: string } }[];
};

const DEFAULT_CHAT = { pagesBefore: 5, pagesAfter: 5, imagesBefore: 0, imagesAfter: 0, maxScreenshots: 3, maxQuotes: 4, maxAgentRounds: 2 };

async function providerRequests(page: Page): Promise<ProviderRequest[]> {
  return (await (await page.request.get('http://127.0.0.1:4010/state')).json()).requests;
}

async function saveChatSettings(page: Page, chat: Record<string, number>) {
  const response = await page.request.put('/api/settings', { data: { chat }, headers: { Origin: 'http://127.0.0.1:3100' } });
  expect(response.ok()).toBe(true);
}

async function chatSettings(page: Page): Promise<Record<string, number>> {
  return (await (await page.request.get('/api/settings')).json()).settings.chat;
}

async function ask(page: Page, question: string) {
  const answers = page.locator('[data-testid="message"].assistant');
  const before = await answers.count();
  const input = page.getByRole('textbox', { name: '你的问题' });
  await input.fill(question);
  await input.press('Enter');
  await expect(answers.nth(before)).toHaveAttribute('data-status', 'completed', { timeout: 15_000 });
}

const tabs = (page: Page) => page.getByTestId('chat-tab');

test.beforeEach(async ({ page }) => {
  await page.request.get('http://127.0.0.1:4010/reset');
  await resetLearningData(page);
  await saveChatSettings(page, DEFAULT_CHAT);
  await page.goto('/');
});

test.afterEach(async ({ page }) => {
  await saveChatSettings(page, DEFAULT_CHAT);
});

test('each tab is its own conversation: 「+」 opens one, the model sees only that tab, tabs survive a reload and close on a second click', async ({ page }) => {
  await uploadDocument(page, { name: '标签页.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Tabs') });

  // Tabs stay vertically centred, clear of the header edges.
  const collapse = (await page.getByTestId('chat-collapse').boundingBox())!;
  const bar = (await page.getByTestId('chat-tabs').boundingBox())!;
  const divider = (await page.getByTestId('chat-tabs').locator('.chat-tabs-divider').boundingBox())!;
  const firstTab = (await tabs(page).first().boundingBox())!;
  const plus = (await page.getByTestId('chat-tab-new').boundingBox())!;
  const middle = (box: { y: number; height: number }) => box.y + box.height / 2;
  expect(Math.abs(middle(divider) - middle(collapse))).toBeLessThan(2);
  expect(Math.abs(middle(firstTab) - middle(collapse))).toBeLessThan(2);
  expect(firstTab.y - bar.y).toBeGreaterThanOrEqual(4);
  expect(bar.y + bar.height - firstTab.y - firstTab.height).toBeGreaterThanOrEqual(4);
  expect(divider.x).toBeGreaterThan(collapse.x + collapse.width);
  expect(firstTab.x).toBeGreaterThan(divider.x);
  // 「+」 follows the last tab while the tabs fit.
  expect(plus.x - (firstTab.x + firstTab.width)).toBeLessThan(12);
  await expect(tabs(page)).toHaveText(['新对话']);

  await ask(page, '第一个对话的问题');
  await expect(tabs(page)).toHaveText(['第一个对话的问题']);

  await page.getByTestId('chat-tab-new').click();
  await expect(tabs(page)).toHaveText(['第一个对话的问题', '新对话']);
  await expect(tabs(page).nth(1)).toHaveClass(/active/);
  const current = tabs(page).nth(1);
  await expect(current).toHaveCSS('outline-width', '1px');
  const course = page.getByTestId('session-row').first();
  for (const key of ['border-radius', 'outline-color', 'box-shadow']) {
    await expect(current).toHaveCSS(key, await course.evaluate((el, property) => getComputedStyle(el).getPropertyValue(property), key));
  }
  await expect(tabs(page).nth(1)).toHaveCSS('background-color', /^rgba\(.*0\.\d+\)$/);
  await expect(tabs(page).first()).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(page.getByTestId('message')).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: '你的问题' })).toBeFocused();

  await ask(page, '第二个对话的问题');
  await expect(tabs(page)).toHaveText(['第一个对话的问题', '第二个对话的问题']);
  const context = JSON.stringify((await providerRequests(page)).at(-1)!.messages);
  expect(context).toContain('第二个对话的问题');
  expect(context).not.toContain('第一个对话的问题');

  await tabs(page).first().getByRole('tab').click();
  await expect(page.locator('[data-testid="message"].user')).toHaveCount(1);
  await expect(page.locator('[data-testid="message"].user')).toContainText('第一个对话的问题');

  // After a reload the tabs come back and the tab asked in last is open.
  await page.reload();
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  await expect(tabs(page)).toHaveText(['第一个对话的问题', '第二个对话的问题']);
  await expect(tabs(page).nth(1)).toHaveClass(/active/);
  await expect(page.locator('[data-testid="message"].user')).toContainText('第二个对话的问题');

  // A tab with questions closes only on the second click; its questions are gone after a reload.
  const close = tabs(page).nth(1).getByTestId('chat-tab-close');
  await close.click();
  await expect(tabs(page)).toHaveCount(2);
  await expect(close).toHaveAttribute('aria-label', '再点一次关闭，并删除这个对话的问答');
  await close.click();
  await expect(tabs(page)).toHaveText(['第一个对话的问题']);
  await expect(tabs(page).first()).toHaveClass(/active/);
  await expect(page.getByTestId('chat-tab-close')).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  await expect(tabs(page)).toHaveText(['第一个对话的问题']);
});

test('dragging a chat moves only that tab, Escape cancels, and the saved order survives reload', async ({ page }) => {
  await uploadDocument(page, { name: '排序.md', mimeType: 'text/markdown', buffer: Buffer.from('# 排序') });
  await ask(page, '第一题');
  await page.getByTestId('chat-tab-new').click();
  await ask(page, '第二题');
  const first = tabs(page).first(), second = tabs(page).nth(1);
  const from = (await first.getByRole('tab').boundingBox())!;
  const to = (await second.boundingBox())!;
  for (const cancel of [true, false]) {
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + 0.7 * to.width, to.y + to.height / 2, { steps: 6 });
    await expect(first).toHaveClass(/dragging/);
    await expect(first.getByTestId('chat-tab-close')).toHaveCSS('opacity', '0');
    await expect(second).toHaveClass(/displaced/);
    if (cancel) await page.keyboard.press('Escape');
    const saved = cancel ? null : page.waitForResponse(r => r.url().endsWith('/conversations/order') && r.request().method() === 'PUT');
    await page.mouse.up();
    if (saved) expect((await saved).ok()).toBe(true);
    await expect(tabs(page)).toHaveText(cancel ? ['第一题', '第二题'] : ['第二题', '第一题']);
    await expect(page.locator('.chat-tab.active')).toHaveText('第二题');
    await expect(page.locator('[data-testid="message"].user .user-text')).toHaveText('第二题');
  }
  await page.reload();
  await expect(tabs(page)).toHaveText(['第二题', '第一题']);
  await expect(first).toHaveClass(/active/);
  await second.getByRole('tab').press('Alt+ArrowLeft');
  await expect(tabs(page)).toHaveText(['第一题', '第二题']);
  await expect(second).toHaveClass(/active/);
  await first.getByRole('tab').click();
  await expect(page.locator('[data-testid="message"].user .user-text')).toHaveText('第一题');
});

test('tabs that do not fit scroll sideways behind fades while 「+」 stays at the right edge', async ({ page }) => {
  await uploadDocument(page, { name: '很多标签页.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Many tabs') });
  const plus = page.getByTestId('chat-tab-new');
  for (let count = 2; count <= 14; count += 1) {
    await plus.click();
    await expect(tabs(page)).toHaveCount(count);
  }
  const scroller = page.getByTestId('chat-tabs-scroller');
  const size = await scroller.evaluate(element => ({ scrollWidth: element.scrollWidth, clientWidth: element.clientWidth }));
  expect(size.scrollWidth).toBeGreaterThan(size.clientWidth);
  expect(await scroller.evaluate(element => getComputedStyle(element).maskImage)).toContain('linear-gradient');

  // The new (last) tab was scrolled into view: only the start fades.
  await expect(scroller).toHaveClass(/fade-start/);
  await expect(scroller).not.toHaveClass(/fade-end/);
  const bar = (await scroller.boundingBox())!;
  const last = (await tabs(page).last().boundingBox())!;
  expect(last.x + last.width).toBeLessThanOrEqual(bar.x + bar.width + 1);

  // 「+」 sits after the scrolling strip, at the right edge of the chat column.
  const column = (await page.getByTestId('chat-slot').boundingBox())!;
  const pinned = async () => {
    const box = (await plus.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(bar.x + bar.width - 1);
    expect(column.x + column.width - (box.x + box.width)).toBeLessThan(16);
  };
  await pinned();

  // A vertical wheel scrolls the tabs back to the start: now only the end fades, and 「+」 has not moved.
  await scroller.hover();
  await page.mouse.wheel(0, -4000);
  await expect.poll(() => scroller.evaluate(element => element.scrollLeft)).toBe(0);
  await expect(scroller).toHaveClass(/fade-end/);
  await expect(scroller).not.toHaveClass(/fade-start/);
  await pinned();

  // Dragging over the right edge scrolls to a tab that was initially off-screen.
  const first = (await tabs(page).first().getByRole('tab').boundingBox())!;
  const id = await tabs(page).first().getAttribute('data-conversation-id');
  await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2);
  await page.mouse.down();
  await page.mouse.move(bar.x + bar.width - 3, bar.y + bar.height / 2, { steps: 5 });
  await expect(scroller).not.toHaveClass(/fade-end/);
  await page.mouse.up();
  await expect(tabs(page).last()).toHaveAttribute('data-conversation-id', id!);
  await pinned();

  // Any tab can still be opened, and an unused tab closes at once.
  await tabs(page).first().getByRole('tab').click();
  await expect(tabs(page).first()).toHaveClass(/active/);
  await tabs(page).first().getByTestId('chat-tab-close').click();
  await expect(tabs(page)).toHaveCount(13);
});

test('「设置 → 对话」 sets the courseware range sent with a question, and the limits survive reopening', async ({ page }) => {
  await uploadDocument(page, { name: '对话设置.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Chat settings') });
  await page.getByRole('button', { name: '设置' }).click();
  await page.getByTestId('settings-tab-chat').click();
  const field = (key: string) => page.getByTestId(`settings-chat-${key}`).locator('input');
  await expect(field('pagesBefore')).toHaveValue('5');
  await expect(field('pagesAfter')).toHaveValue('5');
  await expect(field('imagesBefore')).toHaveValue('0');
  await expect(field('imagesAfter')).toHaveValue('0');
  for (const key of ['pagesBefore', 'pagesAfter', 'imagesBefore', 'imagesAfter']) {
    const fits = await field(key).evaluate(input => {
      const context = document.createElement('canvas').getContext('2d')!;
      context.font = getComputedStyle(input).font;
      return input.clientWidth >= Math.ceil(context.measureText('20').width);
    });
    expect(fits, key + ' should fit the two-digit maximum').toBe(true);
  }
  for (const key of ['imagesBefore', 'imagesAfter']) {
    await field(key).fill('99');
    await field(key).blur();
    await expect(field(key)).toHaveValue('5');
  }
  await expect(field('maxScreenshots')).toHaveValue('3');
  await expect(field('maxQuotes')).toHaveValue('4');
  await expect(field('maxAgentRounds')).toHaveValue('2');

  for (const [key, value] of [['pagesBefore', '0'], ['pagesAfter', '1'], ['maxScreenshots', '6'], ['maxQuotes', '10'], ['maxAgentRounds', '3']]) {
    await field(key).fill(value);
    await field(key).blur();
  }
  await expect.poll(() => chatSettings(page)).toEqual({ pagesBefore: 0, pagesAfter: 1, imagesBefore: 0, imagesAfter: 1, maxScreenshots: 6, maxQuotes: 10, maxAgentRounds: 3 });
  await expect(field('imagesBefore')).toHaveValue('0');
  await expect(field('imagesAfter')).toHaveValue('1');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('settings-tab-chat')).toBeHidden();

  await ask(page, '这一页和后一页是什么关系？');
  const readPages = (await providerRequests(page)).at(-1)!.tools?.find(tool => tool.function?.name === 'read_pages');
  expect(readPages?.function?.description).toContain('只能读取引用页之前最多 0 页、之后最多 1 页');

  await page.reload();
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  await page.getByRole('button', { name: '设置' }).click();
  await page.getByTestId('settings-tab-chat').click();
  await expect(field('pagesBefore')).toHaveValue('0');
  await expect(field('imagesBefore')).toHaveValue('0');
  await expect(field('imagesAfter')).toHaveValue('1');
  await expect(field('maxQuotes')).toHaveValue('10');
  await expect(field('maxAgentRounds')).toHaveValue('3');
});

for (const imagesAfter of [0, 2]) {
  test(`courseware image range ${imagesAfter} sends only requested neighboring screenshots to the model`, async ({ page }) => {
    await saveChatSettings(page, { imagesAfter });
    await page.reload();
    await uploadDocument(page, { name: '图片范围.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Image range') });
    const captures: string[] = [];
    page.on('request', request => {
      if (request.method() === 'POST' && new URL(request.url()).pathname.startsWith('/api/chat/page-images/')) {
        captures.push(request.postDataJSON().image as string);
      }
    });
    await ask(page, '读取前后页');
    const requests = await providerRequests(page);
    const parts = requests.flatMap(request => request.messages)
      .filter(message => message.role === 'user' && Array.isArray(message.content)
        && message.content.some(part => part.type === 'text' && part.text === 'read_pages — page 3'))
      .flatMap(message => Array.isArray(message.content) ? message.content : []);
    const images = parts.filter(part => part.type === 'image_url').map(part => part.image_url.url);
    if (imagesAfter === 0) {
      expect(captures).toEqual([]);
      expect(images).toEqual([]);
    } else {
      expect(captures).toHaveLength(1);
      expect(images).toEqual(captures);
      const decoded = await page.evaluate(async source => {
        const image = new Image();
        image.src = source;
        await image.decode();
        return { width: image.naturalWidth, height: image.naturalHeight };
      }, captures[0]);
      expect(decoded.width).toBeGreaterThan(0);
      expect(decoded.height).toBeGreaterThan(0);
    }
  });
}

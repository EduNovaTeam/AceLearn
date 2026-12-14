import { expect, test, type Page } from '@playwright/test';
import { lesson } from './fixtures';
import { resetLearningData, savedLearningSettings, scrollToPage, uploadDocument } from './support';

async function provider(page: Page): Promise<{ requests: { messages: { content: unknown }[] }[]; aborted: number }> {
  const response = await page.request.get('http://127.0.0.1:4010/state');
  return response.json();
}

async function savedChatWidth(page: Page): Promise<number | null> {
  return (await savedLearningSettings(page)).chatPanel?.width ?? null;
}

test.beforeEach(async ({ page }) => {
  await page.request.get('http://127.0.0.1:4010/reset');
  await resetLearningData(page);
  await page.goto('/');
});

test('questions show their page, stream, stop, keep Markdown with formulas and survive a refresh', async ({ page }) => {
  await uploadDocument(page, { name: '对话.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Chat') });
  const input = page.getByRole('textbox', { name: '你的问题' });
  const send = page.getByTestId('composer-send');

  // Shift+Enter 只换行，Enter 才发送。
  await input.fill('第一行');
  await input.press('Shift+Enter');
  await expect(input).toHaveValue('第一行\n');

  await input.fill('慢速回答');
  await input.press('Enter');
  await expect(page.getByTestId('message')).toHaveCount(2);

  const user = page.locator('[data-testid="message"].user').first();
  const answer = page.locator('[data-testid="message"].assistant').first();
  await expect(user).toContainText('慢速回答');
  await expect(user).toHaveAttribute('data-page', '1');
  await expect(answer).toHaveAttribute('data-page', '1');
  const badge = user.getByTestId('message-page');
  await expect(badge).toHaveText('第 1 页');
  const bubble = user.locator('.bubble');
  await expect.poll(async () => {
    const badgeBox = (await badge.boundingBox())!;
    const bubbleBox = (await bubble.boundingBox())!;
    return badgeBox.y >= bubbleBox.y + bubbleBox.height - 1;
  }).toBe(true);

  // 答案逐段流出，停止按钮在生成期间替代发送按钮。
  const content = answer.getByTestId('message-content');
  await expect.poll(async () => ((await content.textContent()) ?? '').length).toBeGreaterThan(0);
  const length = ((await content.textContent()) ?? '').length;
  await expect.poll(async () => ((await content.textContent()) ?? '').length).toBeGreaterThan(length);
  await expect(send).toHaveAttribute('aria-label', '停止回答');
  await send.click();
  await expect(answer).toHaveAttribute('data-status', 'stopped');
  await expect(answer.getByText('已停止', { exact: true })).toBeVisible();
  await expect.poll(async () => (await provider(page)).aborted).toBeGreaterThan(0);

  // 停止后可以继续提问；完整回答渲染 Markdown 公式。
  await input.fill('讲讲这一页');
  await input.press('Enter');
  const second = page.locator('[data-testid="message"].assistant').nth(1);
  await expect(second).toHaveAttribute('data-status', 'completed', { timeout: 15_000 });
  await expect(second.getByTestId('message-content')).toContainText('本页主题');
  await expect(second.locator('.katex-display')).toHaveCount(1);
  await expect(send).toHaveAttribute('aria-label', '发送问题');
  await expect(user.getByTestId('message-page')).toHaveText('第 1 页');

  // 刷新后两条问答都从本地恢复，状态照旧。
  await page.reload();
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByTestId('message')).toHaveCount(4);
  await expect(page.locator('[data-testid="message"].assistant').first()).toHaveAttribute('data-status', 'stopped');
  await expect(page.locator('[data-testid="message"].assistant').nth(1)).toHaveAttribute('data-status', 'completed');
  await expect(page.locator('[data-testid="message"].user').first()).toContainText('慢速回答');
  expect((await provider(page)).requests).toHaveLength(2);
});

test('selecting page text makes a 20-character quote that is sent above the bubble and jumps back', async ({ page }) => {
  await uploadDocument(page, { name: '引用.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Quote') });
  await scrollToPage(page, 2);
  await expect(page.locator('.pdf-text-layer').nth(1)).toContainText('课件示例');
  await expect.poll(() => page.getByTestId('document-preview').getAttribute('data-focused-page')).toBe('2');

  const second = (await page.locator('.pdf-page').nth(1).boundingBox())!;
  await page.mouse.move(second.x + second.width / 2, second.y + second.height / 2);
  await page.mouse.down();
  const selection = await page.evaluate(() => {
    const root = document.querySelector('[data-quote-root][data-quote-kind="page"][data-quote-page="2"]')!;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
    const range = document.createRange();
    let remaining = 30, started = false;
    for (const node of nodes) {
      const data = node.data;
      if (!data) continue;
      let start = 0;
      if (!started) {
        const index = data.search(/\S/);
        if (index < 0) continue;
        start = index;
        range.setStart(node, start);
        started = true;
      }
      const take = Math.min(remaining, data.length - start);
      remaining -= take;
      if (remaining <= 0) { range.setEnd(node, start + take); break; }
    }
    if (remaining > 0) return '';
    const live = window.getSelection()!;
    live.removeAllRanges();
    live.addRange(range);
    return live.toString();
  });
  await page.mouse.up();

  expect(selection.length).toBeGreaterThanOrEqual(20);
  const collapsed = selection.replace(/\s+/g, ' ').trim();
  const expected = [...collapsed].slice(0, 20).join('') + '…';
  const pending = page.getByTestId('pending-quotes');
  // 选中后只出现「引用」按钮，点击后才加入引用。
  const quoteButton = page.getByTestId('quote-selection');
  await expect(quoteButton).toHaveText('引用');
  await expect(pending.getByTestId('quote-chip')).toHaveCount(0);
  // 输入框上方第一个引用固定是当前聚焦页，没有删除按钮。
  await expect(pending.getByTestId('focus-page-chip')).toHaveText('第 2 页');
  await expect(pending.getByTestId('focus-page-chip').locator('.quote-chip-remove')).toHaveCount(0);
  // 选区先以虚线预引用出现在输入框上方。
  const draft = pending.getByTestId('draft-quote-chip');
  await expect(draft).toHaveText(expected);
  await expect(draft).toHaveCSS('border-top-style', 'dashed');
  const selectionRight = await page.evaluate(() => {
    const rects = [...window.getSelection()!.getRangeAt(0).getClientRects()].filter(rect => rect.width);
    return rects[rects.length - 1].right;
  });
  expect((await quoteButton.boundingBox())!.x).toBeGreaterThanOrEqual(selectionRight);
  await quoteButton.click();
  await expect(quoteButton).toHaveCount(0);
  await expect(draft).toHaveCount(0);
  await expect(pending.getByTestId('quote-chip')).toHaveCount(1);
  await expect(pending.getByTestId('quote-chip').locator('.quote-chip-text')).toHaveText(expected);
  await expect(pending.getByTestId('quote-chip')).toHaveAttribute('data-page', '2');
  // 待发送的引用在原文上高亮（选中状态）。
  await expect.poll(() => page.evaluate(() => CSS.highlights.has('deckrush-quote'))).toBe(true);

  const input = page.getByRole('textbox', { name: '你的问题' });
  await input.fill('这段话是什么意思？');
  await input.press('Enter');
  await expect.poll(async () => (await provider(page)).requests.length).toBe(1);
  // 提问经 agent：整段对话折叠成一条带截图的 user 消息（[文字, 图片] 内容块）。
  const request = (await provider(page)).requests[0].messages.at(-1)?.content;
  const inputText = typeof request === 'string' ? request
    : (request as { type: string; text?: string }[]).filter(part => part.type === 'text').map(part => part.text).join('\n');
  expect(inputText).toContain('【引用 1 · 第 2 页讲义原文】');
  expect(inputText).toContain('【问题】');
  expect(inputText).toContain('这段话是什么意思？');
  await expect(pending.getByTestId('quote-chip')).toHaveCount(0);
  await expect(pending.getByTestId('focus-page-chip')).toHaveText('第 2 页');
  // 发送后原文不再显示引用的选中状态。
  await expect.poll(() => page.evaluate(() => CSS.highlights.has('deckrush-quote'))).toBe(false);

  const user = page.locator('[data-testid="message"].user').first();
  await expect(user).toContainText('这段话是什么意思？');
  await expect(user.getByTestId('message-page')).toHaveText('第 2 页');
  const chip = user.getByTestId('quote-chip');
  await expect(chip).toHaveCount(1);
  await expect(chip.locator('.quote-chip-text')).toHaveText(expected);
  const bubble = user.locator('.bubble');
  const chipBox = (await chip.boundingBox())!;
  const bubbleBox = (await bubble.boundingBox())!;
  expect(chipBox.y + chipBox.height).toBeLessThanOrEqual(bubbleBox.y + 1);
  await expect(page.locator('[data-testid="message"].assistant').first()).toHaveAttribute('data-status', 'completed');

  // 先把视图移回第 1 页（自动聚焦第 1 页），点引用后预览滚到第 2 页并重新聚焦它。
  await scrollToPage(page, 1);
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-focused-page', '1');
  await expect(page.getByTestId('page-focus')).toHaveAttribute('data-mode', 'auto');
  await chip.click();
  await expect.poll(() => page.getByTestId('document-preview').getAttribute('data-focused-page')).toBe('2');
  // 跳转只闪一下黄色，之后已发送的引用也不再高亮。
  await expect.poll(() => page.evaluate(() => CSS.highlights.has('deckrush-flash'))).toBe(true);
  await expect.poll(() => page.evaluate(() => CSS.highlights.has('deckrush-flash')), { timeout: 3000 }).toBe(false);
  expect(await page.evaluate(() => CSS.highlights.has('deckrush-quote'))).toBe(false);
});

test('the chat column collapses to a 44px strip and back, giving its room to the preview; its width persists across refresh', async ({ page }) => {
  await uploadDocument(page, { name: '对话栏.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Panel') });
  const column = page.getByTestId('chat-slot');
  const separator = column.getByRole('separator');
  // 分栏列：260ms 宽度缓动，平面无圆角，左侧 1px 分隔线。
  await expect(column).toHaveCSS('transition-duration', /0\.26s/);
  await expect(column).toHaveCSS('transition-property', /width/);
  await expect(column).toHaveCSS('border-left-width', '1px');
  await expect(page.getByTestId('chat-panel')).toHaveCSS('border-top-left-radius', '0px');
  await expect(separator).toHaveAttribute('aria-valuenow', '400');
  const area = (await page.getByTestId('learning-area').boundingBox())!;
  const previewRight = async () => { const box = (await page.getByTestId('document-preview').boundingBox())!; return Math.round(box.x + box.width); };
  // 对话栏是独立的一列：预览区止于对话栏左侧分隔线，不在对话栏下面。
  expect(await previewRight()).toBe(Math.round(area.x + area.width - 400));

  // 拖动左侧分隔线加宽，宽度写进本地设置；拖得再远也给预览区留出 320px。
  const explanationSlot = (await page.getByTestId('explanation-slot').boundingBox())!.width;
  const widened = Math.round(area.width - explanationSlot - 320);
  expect(widened).toBeGreaterThan(400);
  const grip = (await separator.boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + 200);
  await page.mouse.down();
  await page.mouse.move(grip.x - 200, grip.y + 200, { steps: 8 });
  await page.mouse.up();
  await expect(separator).toHaveAttribute('aria-valuenow', String(widened));
  await expect.poll(async () => (await column.boundingBox())!.width).toBeCloseTo(widened, 0);
  expect((await page.getByTestId('document-preview').boundingBox())!.width).toBeCloseTo(320, 0);
  // 对话栏贴住学习区右缘，输入框在栏内。
  const box = (await column.boundingBox())!;
  expect(box.x + box.width).toBeCloseTo(area.x + area.width, 0);
  const composer = (await page.locator('.composer').boundingBox())!;
  expect(composer.x).toBeGreaterThan(box.x);
  expect(composer.y + composer.height).toBeLessThan(box.y + box.height);

  await page.getByTestId('chat-collapse').click();
  // 收起：列宽缩成右缘 44px 竖栏，展开键在竖栏上。
  await expect.poll(async () => Math.round((await column.boundingBox())!.width)).toBe(44);
  const expand = page.getByTestId('chat-expand');
  await expect(expand).toBeVisible();
  const expandBox = (await expand.boundingBox())!;
  expect(expandBox.x).toBeGreaterThanOrEqual(area.x + area.width - 44);
  await expect(page.getByRole('textbox', { name: '你的问题' })).toBeHidden();
  // 预览区让出位置，一直延伸到竖栏左侧。
  await expect.poll(previewRight).toBe(Math.round(area.x + area.width - 44));

  await expand.click();
  await expect.poll(async () => (await column.boundingBox())!.width).toBeCloseTo(widened, 0);
  await expect(page.getByRole('textbox', { name: '你的问题' })).toBeFocused();
  await expect.poll(() => savedChatWidth(page), { timeout: 10_000 }).toBe(widened);

  await page.reload();
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByTestId('chat-slot').getByRole('separator')).toHaveAttribute('aria-valuenow', String(widened));
  await expect.poll(async () => (await page.getByTestId('chat-slot').boundingBox())!.width).toBeCloseTo(widened, 0);
});

test('a new answer is brought to the top of the feed from its start and stays there while it streams; 「回到底部」 still works', async ({ page }) => {
  await uploadDocument(page, { name: '长回答.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Long') });
  const input = page.getByRole('textbox', { name: '你的问题' });
  const viewport = page.getByTestId('chat-viewport');
  const answerTop = (index: number) => page.evaluate((nth) => {
    const feed = document.querySelector('[data-testid="chat-viewport"]')!;
    const answer = document.querySelectorAll('[data-testid="message"].assistant')[nth];
    return answer.getBoundingClientRect().top - feed.getBoundingClientRect().top - parseFloat(getComputedStyle(feed).paddingTop);
  }, index);

  // A short first answer: room is left under it so its top still reaches the top of the feed.
  await input.fill('第一个问题');
  await input.press('Enter');
  await expect(page.locator('[data-testid="message"].assistant').first()).toHaveAttribute('data-status', 'completed', { timeout: 20_000 });
  await expect.poll(() => answerTop(0)).toBeLessThan(16);
  await expect.poll(() => answerTop(0)).toBeGreaterThan(-1);

  // A long answer: pinned at its start while it streams, not followed to its end.
  await input.fill('滚动回答');
  await input.press('Enter');
  const long = page.locator('[data-testid="message"].assistant').nth(1);
  await expect(long).toHaveAttribute('data-status', 'streaming', { timeout: 10_000 });
  await expect.poll(() => answerTop(1)).toBeLessThan(16);
  await expect(long).toHaveAttribute('data-status', 'completed', { timeout: 20_000 });
  expect(Math.abs(await answerTop(1))).toBeLessThan(16);
  // One backdrop covers both the input and the pending attachments as answers scroll underneath.
  const dock = page.locator('.composer-dock');
  // Chrome may serialize a translucent color-mix() stop as color(srgb … / alpha) or rgba(…).
  await expect(dock).toHaveCSS('background-image', /^linear-gradient\((?:color\(srgb [^)]* \/ |rgba\([^)]*, )0\.\d+\)/);
  await expect(dock).toHaveCSS('backdrop-filter', /blur\([1-9]/);
  await expect(dock.locator('.composer')).toHaveCSS('background-color', /^rgba\(.*0\.\d+\)$/);

  const jump = page.getByTestId('jump-to-bottom');
  await expect(jump).toBeVisible();
  await expect(jump).toHaveAttribute('aria-label', '回到底部');
  await jump.click();
  await expect.poll(() => viewport.evaluate(element => Math.round(element.scrollHeight - element.clientHeight - element.scrollTop)))
    .toBeLessThan(40);
  await expect(jump).toHaveCount(0);
});

test('[[p:n]] in an answer is a page link that jumps the preview; a finished answer can be quoted', async ({ page }) => {
  await uploadDocument(page, { name: '页面链接.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Links') });
  const input = page.getByRole('textbox', { name: '你的问题' });
  await input.fill('页面链接');
  await input.press('Enter');
  const answer = page.locator('[data-testid="message"].assistant').first();
  await expect(answer).toHaveAttribute('data-status', 'completed', { timeout: 20_000 });
  // The system prompt asks for the [[p:n]] format.
  const system = (await provider(page)).requests[0].messages[0].content;
  expect(String(system)).toContain('[[p:5]]');

  const links = answer.locator('a.page-link');
  await expect(links).toHaveCount(1);
  await expect(links).toHaveText('第 2 页');
  await page.mouse.move(0, 0);
  await expect(links).toHaveCSS('text-decoration-line', 'underline');
  await expect(links).toHaveCSS('text-decoration-style', 'dashed');
  await answer.getByTestId('message-content').screenshot({ path: 'test-results/page-link-idle.png' });
  await links.hover();
  await expect(links).toHaveCSS('text-decoration-line', 'underline');
  await expect(links).toHaveCSS('text-decoration-style', 'solid');
  await answer.getByTestId('message-content').screenshot({ path: 'test-results/page-link-hover.png' });
  await page.mouse.move(0, 0);
  await expect(links).toHaveCSS('text-decoration-style', 'dashed');
  // A page the courseware does not have stays literal text.
  await expect(answer.getByTestId('message-content')).toContainText('[[p:9]]');
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-focused-page', '1');
  const url = page.url();
  await links.click();
  await expect.poll(() => page.getByTestId('document-preview').getAttribute('data-focused-page')).toBe('2');
  expect(page.url()).toBe(url);

  // Select the first two characters of the finished answer, as a mouse drag would.
  const box = (await answer.getByTestId('message-content').boundingBox())!;
  await page.mouse.move(box.x + 4, box.y + 4);
  await page.mouse.down();
  await page.evaluate(() => {
    const root = document.querySelector('[data-testid="message"].assistant [data-quote-root][data-quote-kind="answer"]')!;
    const node = document.createTreeWalker(root, NodeFilter.SHOW_TEXT).nextNode()!;
    const range = document.createRange();
    range.setStart(node, 0);
    range.setEnd(node, 2);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
  });
  await page.mouse.up();
  const quoteButton = page.getByTestId('quote-selection');
  await expect(quoteButton).toBeVisible();
  await quoteButton.click();
  const pending = page.getByTestId('pending-quotes');
  await expect(pending.getByTestId('quote-chip')).toHaveAttribute('data-kind', 'answer');
  await expect(pending.getByTestId('quote-chip').locator('.quote-chip-text')).toHaveText('回到');

  await input.fill('继续解释');
  await input.press('Enter');
  await expect.poll(async () => (await provider(page)).requests.length).toBe(2);
  expect(JSON.stringify((await provider(page)).requests[1].messages.at(-1)?.content)).toContain('【引用 1 · 之前的回答】');
  await expect(page.locator('[data-testid="message"].assistant').nth(1)).toHaveAttribute('data-status', 'completed', { timeout: 20_000 });

  // The sent chip reveals and flashes the quoted answer text.
  const sent = page.locator('[data-testid="message"].user').nth(1).getByTestId('quote-chip');
  await page.getByTestId('chat-viewport').evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await sent.click();
  await expect.poll(() => page.evaluate(() => CSS.highlights.has('deckrush-flash'))).toBe(true);
});

test('an answer still streaming offers no 「引用」 for its text', async ({ page }) => {
  await uploadDocument(page, { name: '流式.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Streaming') });
  const input = page.getByRole('textbox', { name: '你的问题' });
  await input.fill('慢速回答');
  await input.press('Enter');
  const answer = page.locator('[data-testid="message"].assistant').first();
  await expect(answer.getByTestId('message-content')).toContainText('部分回答 1');
  await expect(answer.locator('[data-quote-root]')).toHaveCount(0);
  await page.getByTestId('composer-send').click();
  await expect(answer).toHaveAttribute('data-status', 'stopped');
  await expect(answer.locator('[data-quote-root]')).toHaveCount(0);
});

test('the model\'s thinking sits collapsed above the answer as 「思考过程」, expands to its text and survives a refresh', async ({ page }) => {
  await uploadDocument(page, { name: '思考.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Thinking') });
  const input = page.getByRole('textbox', { name: '你的问题' });
  await input.fill('展示思考：这一页讲什么？');
  await input.press('Enter');
  const answer = page.locator('[data-testid="message"].assistant').first();
  const reasoning = answer.getByTestId('message-reasoning');
  // Only thinking has arrived so far: spinner + 「思考中 · 已推理 N 字」.
  await expect(reasoning.getByTestId('message-reasoning-toggle')).toContainText(/思考中 · 已推理 \d+ 字/);
  await expect(answer).toHaveAttribute('data-status', 'completed', { timeout: 15_000 });
  await expect(answer.getByTestId('message-content')).toContainText('本页主题');
  await expect(reasoning.getByTestId('message-reasoning-toggle')).toHaveText('思考过程');
  await expect(reasoning.getByTestId('message-reasoning-content')).toBeHidden();
  await reasoning.getByTestId('message-reasoning-toggle').click();
  await expect(reasoning.getByTestId('message-reasoning-content')).toContainText('先看本页标题与图表，再确认公式 $x^2+y^2$ 的含义。');

  await page.reload();
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  const restored = page.locator('[data-testid="message"].assistant').first().getByTestId('message-reasoning');
  await restored.getByTestId('message-reasoning-toggle').click();
  await expect(restored.getByTestId('message-reasoning-content')).toContainText('再确认公式');
});

test('tool calls show live in the thinking row and sit in the reasoning timeline where they happened, also after a refresh', async ({ page }) => {
  await uploadDocument(page, { name: '工具调用.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Tools') });
  const input = page.getByRole('textbox', { name: '你的问题' });
  await input.fill('读取前后页再回答');
  await input.press('Enter');
  const answer = page.locator('[data-testid="message"].assistant').first();
  const toggle = answer.getByTestId('message-reasoning-toggle');
  // First the thinking label, then the page reading takes its place until the model goes on.
  await expect(toggle).toContainText(/思考中 · 已推理 \d+ 字/);
  await expect(toggle).toHaveText('读取第 1 页、第 3 页');
  await expect(answer).toHaveAttribute('data-status', 'completed', { timeout: 15_000 });
  await expect(toggle).toHaveText('思考过程 · 1 次工具调用');
  const request = (await provider(page)).requests;
  expect(request).toHaveLength(2);

  await toggle.click();
  const call = answer.getByTestId('tool-call');
  await expect(call).toHaveAttribute('data-tool', 'read_pages');
  await expect(call).toHaveAttribute('data-status', 'done');
  await expect(call).toContainText('读取第 1 页、第 3 页');
  await expect(call).toContainText('已完成');
  // The call comes after the reasoning that led to it.
  expect(await answer.getByTestId('message-reasoning-content').evaluate(panel => [...panel.children].map(node => node.tagName)))
    .toEqual(['PRE', 'DIV']);

  await page.reload();
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  const restored = page.locator('[data-testid="message"].assistant').first();
  await expect(restored.getByTestId('message-reasoning-toggle')).toHaveText('思考过程 · 1 次工具调用');
  await restored.getByTestId('message-reasoning-toggle').click();
  await expect(restored.getByTestId('tool-call')).toContainText('读取第 1 页、第 3 页');
});

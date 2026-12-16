import { expect, test, type Page } from '@playwright/test';
import { lesson } from './fixtures';
import { resetLearningData, uploadDocument } from './support';

const users = (page: Page) => page.locator('[data-testid="message"].user');
const answers = (page: Page) => page.locator('[data-testid="message"].assistant');
async function ask(page: Page, text: string) {
  const before = await answers(page).count();
  const input = page.getByRole('textbox', { name: '你的问题', exact: true });
  await input.fill(text);
  await input.press('Enter');
  await expect(answers(page)).toHaveCount(before + 1);
  await expect(answers(page).last()).toHaveAttribute('data-status', 'completed');
}

test.beforeEach(async ({ page }) => {
  await page.request.get('http://127.0.0.1:4010/reset');
  await resetLearningData(page);
  await page.request.put('/api/settings', { headers: { Origin: 'http://127.0.0.1:3100' }, data: { capabilities: { memory: false, personalization: false } } });
  await page.goto('/');
  await uploadDocument(page, { name: 'features.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Features') });
});

test('a continued answer stays in one bubble; an exhausted answer retains its text and stopped state on reload', async ({ page }) => {
  await ask(page, '分段续写');
  await expect(answers(page).first().getByTestId('message-content')).toHaveText('甲段乙段');
  const input = page.getByRole('textbox', { name: '你的问题', exact: true });
  await input.fill('连续截断');
  await input.press('Enter');
  await expect(answers(page)).toHaveCount(2);
  await expect(answers(page).last()).toHaveAttribute('data-status', 'stopped');
  await page.reload();
  await expect(answers(page).last()).toHaveAttribute('data-status', 'stopped');
  await expect(answers(page).last().getByTestId('message-content')).toHaveText('甲段乙段乙段');
});

test('copies input and output, shows context occupancy and restores it', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await ask(page, '预算与复制原文');
  await users(page).first().getByTestId('message-copy').click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('预算与复制原文');
  await answers(page).first().getByTestId('message-copy').click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('本页主题');
  const ring = page.getByTestId('context-budget');
  await expect(ring).toHaveCount(1);
  await ring.hover();
  await expect(page.getByRole('tooltip')).toContainText(/\d.*\|.*131,072.*\|.*%/);
  const budget = await ring.getAttribute('aria-label');
  const { settings } = await (await page.request.get('/api/settings')).json();
  const headers = { Origin: new URL(page.url()).origin };
  try {
    for (const theme of ['rose-pine-dawn', 'rose-pine-moon']) {
      expect((await page.request.put('/api/settings', { headers, data: { theme } })).ok()).toBe(true);
      await page.reload();
      await expect(page.getByTestId('context-budget')).toHaveAttribute('aria-label', budget!);
      const colors = await ring.evaluate(element => {
        const style = getComputedStyle(element);
        const context = document.createElement('canvas').getContext('2d')!;
        const normalized = (color: string) => { context.fillStyle = color; return context.fillStyle; };
        return {
          primary: normalized(style.color),
          used: normalized(getComputedStyle(element.querySelector('.budget-used')!).stroke),
          unused: normalized(getComputedStyle(element.querySelector('.budget-track')!).stroke),
          neutral: normalized(style.getPropertyValue('--nw-border-strong')),
          background: normalized(getComputedStyle(element.closest('.history')!).backgroundColor),
        };
      });
      expect(colors.used).toBe(colors.primary);
      expect(colors.unused).toBe(colors.neutral);
      expect(colors.unused).not.toBe(colors.background);
      await page.getByTestId('chat-panel').screenshot({ path: `test-results/context-ring-${theme}.png` });
    }
  } finally {
    await page.request.put('/api/settings', { headers, data: { theme: settings.theme } });
  }
});

test('a code block copy button stays behind the composer when they overlap', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await ask(page, '滚动回答，附上代码示例');
  const feed = page.getByTestId('chat-viewport');
  const copy = answers(page).last().getByRole('button', { name: '复制代码' });
  const input = page.getByRole('textbox', { name: '你的问题', exact: true });
  await input.fill('第一行\n第二行');
  await expect(page.locator('.composer')).toHaveClass(/stacked/);
  await input.press('Tab');
  await expect(input).not.toBeFocused();

  const textbox = (await input.boundingBox())!;
  const button = (await copy.boundingBox())!;
  const targetY = textbox.y + textbox.height / 2;
  await feed.evaluate((el, dy) => { el.scrollTop += dy; }, button.y + button.height / 2 - targetY);
  const covered = (await copy.boundingBox())!;
  await page.mouse.click(covered.x + covered.width / 2, covered.y + covered.height / 2);
  await expect(input).toBeFocused();
  await page.keyboard.insertText('继续');
  await expect(input).toHaveValue(/继续/);

  await feed.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await copy.click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('const answer = 42;\n');
});

test('editing text creates a persistent branch, preserves the old continuation and excludes it from new model context', async ({ page }) => {
  await ask(page, '原始问题甲');
  await ask(page, '旧分支后续乙');
  await users(page).first().getByTestId('message-edit').click();
  await page.getByRole('textbox', { name: '修改已发送内容' }).fill('改写问题丙');
  await page.getByTestId('message-edit-send').click();
  await expect(users(page)).toHaveCount(1);
  await expect(users(page).first()).toContainText('改写问题丙');
  await expect(answers(page).first()).toHaveAttribute('data-status', 'completed');
  await expect(page.getByTestId('message-branches')).toContainText('2/2');
  await ask(page, '新分支后续丁');
  const trace = await (await page.request.get('http://127.0.0.1:4010/state')).json();
  const prompt = JSON.stringify(trace.requests.at(-1).messages);
  expect(prompt).toContain('改写问题丙');
  expect(prompt).not.toContain('原始问题甲');
  expect(prompt).not.toContain('旧分支后续乙');
  await page.reload();
  await expect(users(page)).toHaveCount(2);
  await expect(users(page).first()).toContainText('改写问题丙');
  const requestsBefore = trace.requests.length;
  await page.getByRole('button', { name: '上一个分支', exact: true }).click();
  await expect(users(page).first()).toContainText('原始问题甲');
  await expect(users(page).last()).toContainText('旧分支后续乙');
  await expect(page.getByTestId('message-branches')).toContainText('1/2');
  await page.getByRole('button', { name: '下一个分支', exact: true }).click();
  await expect(users(page).last()).toContainText('新分支后续丁');
  expect((await (await page.request.get('http://127.0.0.1:4010/state')).json()).requests).toHaveLength(requestsBefore);
  await page.screenshot({ path: 'test-results/chat-branches-budget.png', fullPage: true });
});

const completedSave = (page: Page) => page.waitForResponse(response =>
  response.url().endsWith('/messages') && response.request().method() === 'PUT' && response.ok()
  && response.request().postDataJSON().messages.some((message: { role: string; status: string }) =>
    message.role === 'assistant' && message.status === 'completed'));

test('a locally failed question reveals the new answer when edited and resubmitted', async ({ page }) => {
  const saved = completedSave(page);
  await ask(page, '先前一轮');
  await saved;
  const messages = '**/api/learning/sessions/*/messages';
  let failed = 0;
  await page.route(messages, async route => {
    failed++;
    await route.abort('failed');
  }, { times: 2 });
  const input = page.getByRole('textbox', { name: '你的问题', exact: true });
  await input.fill('未写入的提问');
  await input.press('Enter');
  await expect(answers(page).nth(1)).toHaveAttribute('data-status', 'error');
  expect(failed).toBe(2);
  await users(page).nth(1).getByTestId('message-edit').click();
  await page.getByRole('textbox', { name: '修改已发送内容' }).fill('滚动回答');
  const resubmitted = completedSave(page);
  await page.getByTestId('message-edit-send').click();
  const answer = answers(page).nth(1);
  await expect(answer).toHaveAttribute('data-status', 'completed');
  await expect.poll(() => answer.evaluate(el => {
    const feed = el.closest<HTMLElement>('[data-testid="chat-viewport"]')!;
    return Math.abs(el.getBoundingClientRect().top - feed.getBoundingClientRect().top - parseFloat(getComputedStyle(feed).paddingTop));
  })).toBeLessThan(16);
  await resubmitted;
  await page.reload();
  await expect(users(page)).toHaveCount(2);
  await expect(users(page).nth(1)).toContainText('滚动回答');
  await expect(answers(page).nth(1)).toHaveAttribute('data-status', 'completed');
});

test('a lost acknowledgement after a committed save does not duplicate or renumber the next turn', async ({ page }) => {
  let committed = false;
  await page.route('**/api/learning/sessions/*/messages', async route => {
    const saved = await route.fetch();
    committed = saved.ok();
    await route.abort('failed');
  }, { times: 1 });
  const initial = completedSave(page);
  await ask(page, '写入后丢失回执');
  await initial;
  expect(committed).toBe(true);
  const followUp = completedSave(page);
  await ask(page, '新的追问');
  await followUp;
  await page.reload();
  await expect(users(page)).toHaveCount(2);
  await expect(answers(page).nth(1)).toHaveAttribute('data-status', 'completed');
  await ask(page, '重载后再问');
  const id = new URL(page.url()).pathname.split('/').at(-1);
  const persisted = async () => (await (await page.request.get(`/api/learning/sessions/${id}`)).json()).messages;
  await expect.poll(async () => (await persisted()).map((row: { sequence: number }) => row.sequence)).toEqual([0, 1, 2, 3, 4, 5]);
});

test('pins the sent question during reasoning, then pins reasoning and final output together', async ({ page }) => {
  await ask(page, '先前一轮');
  const input = page.getByRole('textbox', { name: '你的问题', exact: true });
  await input.fill('等待展示思考：第二轮');
  await input.press('Enter');
  const offset = (role: string) => page.evaluate((role) => {
    const feed = document.querySelector('[data-testid="chat-viewport"]')!;
    const nodes = document.querySelectorAll(`[data-testid="message"].${role}`);
    return nodes[nodes.length - 1].getBoundingClientRect().top - feed.getBoundingClientRect().top - parseFloat(getComputedStyle(feed).paddingTop);
  }, role);
  await expect.poll(async () => Math.abs(await offset('user'))).toBeLessThan(16);
  await expect(answers(page).last().getByTestId('message-reasoning')).toBeVisible();
  await expect(answers(page).last()).toHaveAttribute('data-status', 'completed');
  await expect.poll(async () => Math.abs(await offset('assistant'))).toBeLessThan(16);
});

test('composer layout follows two lines, width and font changes without oscillating', async ({ page }) => {
  const input = page.getByRole('textbox', { name: '你的问题', exact: true });
  const composer = page.locator('.composer');
  const separator = page.getByTestId('chat-slot').getByRole('separator');
  const resize = async (grow: boolean) => {
    const box = (await separator.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + (grow ? -450 : 450), box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
  };
  await resize(true);
  await input.fill('第一行\n第二行');
  await expect(composer).toHaveClass(/stacked/);
  await input.fill('中文换行边界测试中文换行边界测试');
  await expect(composer).not.toHaveClass(/stacked/);
  await resize(false);
  await expect(composer).toHaveClass(/stacked/);
  const states = await composer.evaluate(element => new Promise<boolean[]>(resolve => {
    const values: boolean[] = [];
    const sample = () => { values.push(element.classList.contains('stacked')); if (values.length === 12) resolve(values); else requestAnimationFrame(sample); };
    requestAnimationFrame(sample);
  }));
  expect(states).toEqual(Array(12).fill(true));
  await resize(true);
  await expect(composer).not.toHaveClass(/stacked/);
  await input.evaluate(element => { element.style.fontSize = '40px'; });
  await expect(composer).toHaveClass(/stacked/);
  await input.evaluate(element => { element.style.removeProperty('font-size'); });
  await expect(composer).not.toHaveClass(/stacked/);
  await input.fill('');
  await expect(composer).not.toHaveClass(/stacked/);
  await input.fill('一行\n');
  await expect(composer).toHaveClass(/stacked/);
  await input.fill('短句');
  await expect(composer).not.toHaveClass(/stacked/);
});

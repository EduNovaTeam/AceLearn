import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { E2E_BASE_URL, resetLearningData, uploadInput } from './support';

/** A 2×2 PNG for the relative image next to the Markdown file. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP4z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64');
const filler = (label: string) => Array.from({ length: 8 }, (_, index) => `${label} 第 ${index + 1} 段说明文字，用来撑开这一节的高度。`).join('\n\n');
const NOTES = [
  '# Chapter', filler('Chapter body'),
  '## Part A', filler('A body'), '![chart](images/chart.png)', '$$E=mc^2$$',
  '### Detail A1', filler('A1 body'),
  '### Detail A2', filler('A2 body'),
  '## Part B', filler('B body'),
].join('\n\n');

let folder = '';

async function provider(page: Page): Promise<{ requests: { messages: { role: string; content: unknown }[] }[] }> {
  return (await page.request.get('http://127.0.0.1:4010/state')).json();
}
function lastText(request: { messages: { role: string; content: unknown }[] }): string {
  const user = [...request.messages].reverse().find(message => message.role === 'user');
  const content = user?.content;
  return typeof content === 'string' ? content
    : (content as { type: string; text?: string }[]).filter(part => part.type === 'text').map(part => part.text).join('\n');
}
const setDepth = (page: Page, markdownHeadingDepth: number) => page.request.put('/api/settings', {
  data: { reading: { markdownHeadingDepth } }, headers: { Origin: E2E_BASE_URL },
});
const panel = (page: Page) => page.getByTestId('page-explanation');
const items = (page: Page) => page.getByTestId('explanation-page-item');

async function revealFromList(page: Page, label: string): Promise<void> {
  await page.getByTestId('explanation-pages').click();
  await items(page).filter({ hasText: label }).locator('.page-menu-label').click();
  await expect(page.getByTestId('explanation-page-menu')).toBeHidden();
}

test.beforeEach(async ({ page }) => {
  folder = mkdtempSync(join(tmpdir(), 'deckrush-e2e-markdown-'));
  mkdirSync(join(folder, 'images'));
  writeFileSync(join(folder, 'images', 'chart.png'), PNG);
  writeFileSync(join(folder, '笔记.md'), NOTES);
  await resetLearningData(page);
  await page.request.get('http://127.0.0.1:4010/reset');
  await page.addInitScript((dir) => {
    Object.defineProperty(window, 'deckrush', { value: { filePath: (file: File) => `${dir}/${file.name}` } });
  }, folder);
  await page.goto('/');
});

test.afterEach(async ({ page }) => {
  await setDepth(page, 3);
  await page.request.put('/api/settings', { data: { theme: 'rose-pine-dawn' }, headers: { Origin: E2E_BASE_URL } });
  rmSync(folder, { recursive: true, force: true });
});

test('Markdown opens by headings: sections, focus and explanations follow the heading depth, old ones stay', async ({ page }) => {
  expect((await setDepth(page, 2)).status()).toBe(200);
  await page.reload();
  await uploadInput(page).setInputFiles({ name: '笔记.md', mimeType: 'text/markdown', buffer: Buffer.from(NOTES) });
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  // One section per heading, no page numbers; formulas and the relative image render.
  await expect(page.locator('section.md-unit')).toHaveCount(5);
  await expect(page.getByTestId('page-indicator')).toHaveCount(0);
  await expect(page.locator('section.md-unit .katex').first()).toBeVisible();
  await expect.poll(() => page.locator('section.md-unit img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(2);

  // Depth 2: the list shows Chapter, Part A and Part B; Detail A1 / A2 belong to Part A.
  await page.getByTestId('explanation-pages').click();
  await expect(items(page)).toHaveText(['Chapter', 'Part A', 'Part B']);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('explanation-page-menu')).toBeHidden();
  await revealFromList(page, 'Part A');
  await expect(page.getByTestId('explanation-title')).toHaveText('「Part A」讲解');
  await expect(page.getByTestId('explanation-empty')).toContainText('这一节还没有讲解');
  await page.getByTestId('explanation-start').click();
  await expect(panel(page).getByTestId('explanation-message')).toHaveAttribute('data-status', 'completed', { timeout: 15_000 });
  const explained = lastText((await provider(page)).requests[0]);
  // The whole unit's Markdown source goes to the model as the current material: Part A with its subsections.
  const current = explained.split('【课件材料：第 2 页】')[1].split('【课件材料')[0];
  expect(current).toContain('## Part A');
  expect(current).toContain('A1 body 第 1 段');
  expect(current).toContain('A2 body 第 8 段');
  expect(current).not.toContain('B body');
  // Neighbouring units at depth 2 come along as nearby material.
  expect(explained).toContain('【课件材料：第 1 页】\n# Chapter');
  expect(explained).toContain('【课件材料：第 5 页】\n## Part B');

  // A question sends the heading, its own text and the headings below it without their text.
  const input = page.getByRole('textbox', { name: '你的问题' });
  await expect(page.getByTestId('focus-page-chip')).toContainText('Part A');
  await input.fill('这一节讲什么？');
  await input.press('Enter');
  await expect(page.locator('[data-testid="message"].assistant').last()).toHaveAttribute('data-status', 'completed', { timeout: 15_000 });
  // The page material sits in the first message of this section's run (the explanation's turn), as for any page.
  const request = (await provider(page)).requests.at(-1)!;
  const asked = request.messages.map(message => (typeof message.content === 'string' ? message.content
    : (message.content as { type: string; text?: string }[]).map(part => part.text ?? '').join('\n'))).join('\n');
  expect(lastText(request)).toContain('这一节讲什么？');
  expect(asked).toContain('A body 第 8 段');
  expect(asked).toContain('【下层标题（不含内容）】\n### Detail A1\n### Detail A2');
  expect(asked).not.toContain('A1 body');
  await expect(page.getByTestId('message-page').last()).toHaveText('Part A');

  // Depth 1: new explanations go by chapter, but Part A's explanation is still listed and shown at its spot.
  expect((await setDepth(page, 1)).status()).toBe(200);
  await page.reload();
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  await page.getByTestId('explanation-pages').click();
  await expect(items(page)).toHaveText(['Chapter', 'Part A']);
  await expect(items(page).nth(0)).toHaveAttribute('data-state', 'none');
  await expect(items(page).nth(1)).toHaveAttribute('data-state', 'done');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('explanation-page-menu')).toBeHidden();
  await revealFromList(page, 'Part A');
  await expect(page.getByTestId('explanation-title')).toHaveText('「Part A」讲解');
  await expect(panel(page).getByTestId('explanation-message')).toHaveAttribute('data-status', 'completed');
  await expect(page.getByTestId('focus-page-chip')).toContainText('Chapter');
});

const RICH = [
  '---', 'title: 图表笔记', '---', '', '[TOC]', '',
  '# 流程 {#flow}', '', '```mermaid', 'flowchart LR', '  A[开始] --> B{判断}', '  B -->|是| C[结束]', '```', '',
  '> [!WARNING] 注意', '> 先看流程图。', '',
  '# 链接', '', filler('Link body'), '',
  '[回到流程](#flow) [另一篇](other.md) \\(a^2\\)', '',
  '# 附录', '', filler('Appendix one'), '', filler('Appendix two'), '', filler('Appendix three'),
].join('\n');

test('Markdown draws mermaid diagrams in the theme colours, redraws them on a theme switch, and follows #anchors', async ({ page }) => {
  writeFileSync(join(folder, '图表.md'), RICH);
  await uploadInput(page).setInputFiles({ name: '图表.md', mimeType: 'text/markdown', buffer: Buffer.from(RICH) });
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  const diagram = page.locator('.md-diagram');
  await expect(diagram).toHaveAttribute('data-state', 'rendered');
  await expect(diagram).toHaveAttribute('data-theme', 'rose-pine-dawn');
  await expect(diagram.locator('svg')).toContainText('判断');
  await expect(diagram.locator('.md-diagram-source')).toBeHidden();
  const nodeFill = () => diagram.locator('svg .node').first().locator('rect, polygon').first().evaluate(node => getComputedStyle(node).fill);
  const lightFill = await nodeFill();
  // The rest of the note syntax: front matter, table of contents, callout, \( \) math.
  await expect(page.locator('.md-front-matter')).toContainText('title: 图表笔记');
  await expect(page.locator('.md-toc a')).toHaveText(['流程', '链接', '附录']);
  await expect(page.locator('.md-callout-warning .md-callout-title')).toHaveText('注意');
  await expect(page.locator('section.md-unit', { has: page.locator('#md-链接') }).locator('.katex')).toHaveCount(1);

  // Switching the theme in 「设置 → 个性化」 redraws the diagram in the new colours.
  await page.getByRole('button', { name: '设置' }).click();
  await page.getByTestId('settings-tab-personalization').click();
  await page.locator('.theme-select').click();
  await page.locator('.n-base-select-option', { hasText: 'Rosé Pine Moon' }).click();
  await page.keyboard.press('Escape');
  await expect(diagram).toHaveAttribute('data-theme', 'rose-pine-moon');
  expect(await nodeFill()).not.toBe(lightFill);

  // #anchors scroll the preview to the heading; a link to another local file stays on the page.
  const preview = page.getByTestId('document-preview');
  await page.locator('.md-toc a', { hasText: '链接' }).click();
  const headingTop = (id: string) => page.locator(`#${id}`).evaluate((heading) => {
    const host = document.querySelector('[data-testid="document-preview"]')!.getBoundingClientRect();
    return heading.getBoundingClientRect().top - host.top;
  });
  await expect.poll(() => headingTop('md-链接')).toBeLessThan(120);
  const url = page.url();
  await page.locator('a[href="other.md"]').click();
  await page.locator('a[href="#flow"]', { hasText: '回到流程' }).click();
  await expect.poll(() => headingTop('md-flow')).toBeLessThan(120);
  expect(page.url()).toBe(url);
  await expect(preview).toHaveAttribute('data-ready', 'true');
});

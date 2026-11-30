import { writeFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { lesson } from './fixtures';
import { scrollToPage, uploadDocument } from './support';

/**
 * Real-model acceptance (E2E_REAL_MODEL=1, model from E2E_MODEL_BASE_URL / E2E_MODEL_API_KEY / E2E_MODEL_ID, never
 * stored in the repo). The lesson PDF has three pages; page 3 carries "Formula: x^2 + y^2", so a question asked on
 * page 1 about page 3 can only be answered through read_pages (tool calls on) or the inlined nearby text (off).
 * The model's real output is attached to the report as evidence.
 */
test.describe.configure({ mode: 'serial' });
test.setTimeout(240_000);

const fileName = '真实模型验收.pdf';
const lecture = (page: Page) => page.getByTestId('page-explanation').getByTestId('explanation-message').first();

async function patchSettings(page: Page, patch: unknown) {
  const response = await page.request.put('/api/settings', { data: patch, headers: { Origin: new URL(page.url()).origin } });
  expect(response.ok()).toBe(true);
}

/** Changes fields of the built-in default model row (the only one this test configures). */
async function updateDefaultModel(page: Page, fields: Record<string, unknown>) {
  const { settings } = await (await page.request.get('/api/settings')).json();
  const [first, ...rest] = settings.models;
  await patchSettings(page, { models: [{ ...first, ...fields }, ...rest] });
}

async function evidence(name: string, body: string) {
  await writeFile(test.info().outputPath(name), body);
  await test.info().attach(name, { body, contentType: 'text/plain' });
}

/** Sends a question and returns the answer, its thinking section and the raw /api/chat stream (to see tool chunks). */
async function ask(page: Page, question: string) {
  const answers = page.getByTestId('chat-viewport').getByTestId('message');
  const before = await answers.count();
  const streamed = page.waitForResponse(response => response.url().endsWith('/api/chat') && response.request().method() === 'POST');
  await page.getByRole('textbox', { name: '你的问题' }).fill(question);
  await page.getByTestId('composer-send').click();
  const body = await (await streamed).text();
  await expect(page.getByTestId('composer-send')).toHaveAttribute('aria-label', '发送问题', { timeout: 180_000 });
  await expect(page.getByTestId('generation-feedback')).toHaveCount(0);
  const message = answers.nth(before + 1);
  const answer = message.getByTestId('message-content');
  await expect(answer).not.toBeEmpty();
  return { text: await answer.innerText(), body, reasoning: message.getByTestId('message-reasoning') };
}

test('explains and answers with a real model, with and without tools, in both languages', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await uploadDocument(page, { name: fileName, mimeType: 'application/pdf', buffer: await lesson(false, 'RealModel') });
  await expect(page.locator('.pdf-page')).toHaveCount(3);

  // 1. Explanation of page 1 (image + text).
  await page.locator('.pdf-page').first().hover();
  await page.getByTestId('explain-page').first().click();
  await expect(lecture(page)).toHaveAttribute('data-status', 'completed', { timeout: 180_000 });
  const explanation = await lecture(page).innerText();
  await evidence('1-explanation-zh.txt', explanation);
  expect(explanation).not.toContain('模型请求失败');
  expect(explanation.replace(/\s+/g, '').length).toBeGreaterThan(80);
  expect(explanation).toMatch(/[\u4e00-\u9fa5]{10,}/);

  // 2. Question about page 3 asked on page 1: the model has to read it with read_pages.
  const withTools = await ask(page, '第 3 页上写的公式是什么？请只回答公式本身。');
  await evidence('2-answer-tools.txt', `${withTools.text}\n\n--- stream ---\n${withTools.body}`);
  expect(withTools.body).toContain('read_pages');
  expect(withTools.text).toMatch(/x/i);
  expect(withTools.text).toMatch(/y/i);

  // 3. Tool calls off: one request, nearby pages' text inlined, no tool chunks.
  await updateDefaultModel(page, { toolCalls: false });
  const withoutTools = await ask(page, '再确认一次：第 3 页上的公式是什么？只回答公式。');
  await evidence('3-answer-no-tools.txt', `${withoutTools.text}\n\n--- stream ---\n${withoutTools.body}`);
  expect(withoutTools.body).not.toContain('read_pages');
  expect(withoutTools.text).toMatch(/x/i);
  await updateDefaultModel(page, { toolCalls: true });

  // 4. Thinking on: reasoning streams (also across the read_pages step), is shown collapsed and is kept after reload.
  await updateDefaultModel(page, { reasoningEffort: 'low' });
  const thinking = await ask(page, '第 2 页和第 3 页分别讲了什么？各用一句话。');
  await expect(thinking.reasoning.getByTestId('message-reasoning-toggle')).toBeVisible();
  await thinking.reasoning.getByTestId('message-reasoning-toggle').click();
  const thought = await thinking.reasoning.getByTestId('message-reasoning-content').innerText();
  await evidence('4-answer-thinking.txt', `${thinking.text}\n\n--- thinking ---\n${thought}\n\n--- stream ---\n${thinking.body}`);
  expect(thinking.body).toContain('reasoning-delta');
  expect(thought.replace(/\s+/g, '').length).toBeGreaterThan(20);
  await page.reload();
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  const restored = page.getByTestId('chat-viewport').getByTestId('message-reasoning').last();
  await restored.getByTestId('message-reasoning-toggle').click();
  await expect(restored.getByTestId('message-reasoning-content')).toContainText(thought.trim().slice(0, 10));
  await updateDefaultModel(page, { reasoningEffort: 'none' });

  // 4b. Learning memory: an explicit "remember" goes through a memory/profile write tool and is listed in /api/profile.
  const remembered = await ask(page, '请记住：我是通信工程专业大一学生，以后讲解时请多举生活中的例子。');
  await evidence('4b-answer-memory.txt', `${remembered.text}\n\n--- stream ---\n${remembered.body}`);
  expect(remembered.body).toMatch(/"toolName":"(profile_remember|memory_save)"/);
  await expect.poll(async () => JSON.stringify(await (await page.request.get('/api/profile')).json())).toMatch(/通信工程|生活中的例子/);

  // 5. English UI → English explanation; image input off → text-only request still works.
  await patchSettings(page, { language: 'en' });
  await updateDefaultModel(page, { imageInput: false });
  await page.reload();
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  await scrollToPage(page, 2);
  await expect(page.getByTestId('page-explanation')).toHaveAttribute('data-page', '2');
  await page.locator('.pdf-page').nth(1).hover();
  await page.getByTestId('explain-page').first().click();
  await expect(lecture(page)).toHaveAttribute('data-status', 'completed', { timeout: 180_000 });
  const english = await lecture(page).innerText();
  await evidence('5-explanation-en-text-only.txt', english);
  expect(english.replace(/\s+/g, '').length).toBeGreaterThan(80);
  expect((english.match(/[\u4e00-\u9fa5]/g) ?? []).length).toBeLessThan(english.length / 20);
  await patchSettings(page, { language: 'auto' });
  await updateDefaultModel(page, { imageInput: true });

  expect(errors).toEqual([]);
});

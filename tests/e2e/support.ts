import { expect, type Locator, type Page } from '@playwright/test';

export const E2E_BASE_URL = 'http://127.0.0.1:3100';
/** Full output of the app server started by Playwright, for diagnosing failures. */
export const E2E_SERVER_LOG = './test-results/e2e-server.log';

/** Writes must come from the app's own origin (the server rejects foreign Origins). */
const SAME_ORIGIN = { Origin: E2E_BASE_URL };

/**
 * 每个用例开始前清空当前账号的学习数据（会话、课件、消息）并恢复默认布局偏好，
 * 相当于原先每个用例一份全新的浏览器 IndexedDB。
 */
export async function resetLearningData(page: Page): Promise<void> {
  const listed = await page.request.get('/api/learning/sessions');
  expect(listed.ok()).toBe(true);
  for (const { id } of (await listed.json()).sessions as { id: string }[]) {
    expect((await page.request.delete(`/api/learning/sessions/${id}`, { headers: SAME_ORIGIN })).ok()).toBe(true);
  }
  const reset = await page.request.put('/api/learning/settings', { headers: SAME_ORIGIN, data: {
    sidebarPinned: true, sidebarPosition: 'left', explanationPanel: { collapsed: false, width: 380 }, chatPanel: { collapsed: false, width: 400 },
  } });
  expect(reset.ok()).toBe(true);
}

/** 当前账号保存在服务端的布局偏好。 */
export async function savedLearningSettings(page: Page): Promise<{ chatPanel: { width: number; collapsed: boolean } | null }> {
  return (await (await page.request.get('/api/learning/state')).json()).settings;
}


export async function openSearch(reader: Page, shortcut?: string): Promise<Page> {
  const opened = reader.waitForEvent('popup');
  if (shortcut) await reader.keyboard.press(shortcut);
  else await reader.getByTestId('sidebar-search').click();
  const search = await opened;
  await expect(search).toHaveURL('/search');
  await expect(search.getByTestId('session-search-input')).toBeFocused();
  return search;
}

/** The close event can win the race with Chrome's keydown acknowledgement. Always require
 * the actual window to close and the browser context to remain available. */
export async function closeAuxiliary(page: Page): Promise<void> {
  const closed = page.waitForEvent('close');
  const dispatched = page.keyboard.down('Escape').catch((error: unknown) => {
    if (!(error instanceof Error && error.message.includes('Target page, context or browser has been closed'))) throw error;
  });
  await Promise.all([closed, dispatched]);
  expect(page.context().pages().length).toBeGreaterThan(0);
}

export async function openSettings(reader: Page, tab: string): Promise<Page> {
  const opened = reader.waitForEvent('popup');
  await reader.getByTestId('sidebar-settings').click();
  const settings = await opened;
  await expect(settings).toHaveURL('/settings');
  await settings.getByTestId(`settings-tab-${tab}`).click();
  return settings;
}


/** 课件标签；标题来自课件文件名或已有的会话名称。 */
export function sessionRow(page: Page, title: string) {
  return page.getByTestId('session-row').filter({ hasText: title }).first();
}


/** 默认页 NUpload 内部的 file input；accept 只在用户选择文件时生效，这里直接给它文件。 */
export function uploadInput(page: Page) {
  return page.locator('.n-upload input[type=file]');
}

export interface DocumentFile {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

/**
 * 默认页上传一份课件：发送文件 → 路由跳 /read/<会话 id> → 整份讲义完成布局。
 * 上传只在这一个 file input 上发生，不再有顶栏上传按钮。
 */
export async function uploadDocument(page: Page, file: DocumentFile): Promise<void> {
  await expect(page.getByTestId('upload-dragger')).toBeVisible();
  await expect(page.getByRole('button', { name: /^(新建会话|New session)$/ }))
    .not.toHaveAttribute('aria-disabled', 'true');
  await uploadInput(page).setInputFiles(file);
  await expect(page).toHaveURL(/\/read\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  await expect(sessionRow(page, file.name)).toHaveClass(/active/);
}

/** 文件预览的滚动状态：缩放、滚动位置与当前聚焦页。 */
export interface PreviewState {
  zoom: number;
  scrollTop: number;
  scrollLeft: number;
  focused: number;
  /** 滚动视口（不含滚动条）的大小。 */
  width: number;
  height: number;
}

export async function previewState(page: Page): Promise<PreviewState> {
  return page.evaluate(() => {
    const preview = document.querySelector('[data-testid="document-preview"]') as HTMLElement;
    return {
      zoom: Number(preview.dataset.zoom),
      scrollTop: preview.scrollTop,
      scrollLeft: preview.scrollLeft,
      focused: Number(preview.dataset.focusedPage ?? 0),
      width: preview.clientWidth,
      height: preview.clientHeight,
    };
  });
}

/** 第 pageNumber 页竖直中心与预览区竖直中心的距离（px，带符号：正数表示页在中线下方）。 */
export async function pageOffsetFromCentre(page: Page, pageNumber: number): Promise<number> {
  return page.evaluate((target) => {
    const preview = document.querySelector('[data-testid="document-preview"]') as HTMLElement;
    const box = preview.getBoundingClientRect();
    const element = document.querySelectorAll('.pdf-page')[target - 1].getBoundingClientRect();
    return element.top + element.height / 2 - (box.top + preview.clientHeight / 2);
  }, pageNumber);
}

/**
 * 在预览区上滚动滚轮，让第 pageNumber 页的竖直中心落到预览区竖直中心（用来把后面的页移到可操作的位置）。
 * 只发一次滚轮事件；调用方再用断言等待聚焦框/文字层跟上。
 */
export async function scrollToPage(page: Page, pageNumber: number): Promise<void> {
  const preview = (await page.getByTestId('document-preview').boundingBox())!;
  await page.mouse.move(preview.x + preview.width / 2, preview.y + preview.height / 2);
  await page.mouse.wheel(0, Math.round(await pageOffsetFromCentre(page, pageNumber)));
}

/**
 * 在预览区第 `pageNumber` 页从第一个非空白字符起选中 `length` 个字符，再点「引用」把它加进待发送的引用。
 * 返回被引用的文字（已折叠空白），与引用卡片上的标签同源。
 */
export async function quotePageText(page: Page, pageNumber: number, length: number, destination: Locator = page.getByTestId('pending-quotes')): Promise<string> {
  const before = await destination.getByTestId('quote-chip').count();
  const box = (await page.locator('.pdf-page').nth(pageNumber - 1).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  const selection = await page.evaluate(({ target, count }) => {
    const root = document.querySelector(`[data-quote-root][data-quote-kind="page"][data-quote-page="${target}"]`)!;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
    const range = document.createRange();
    let remaining = count;
    let started = false;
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
      if (remaining <= 0) {
        range.setEnd(node, start + take);
        break;
      }
    }
    if (remaining > 0) return '';
    const live = window.getSelection()!;
    live.removeAllRanges();
    live.addRange(range);
    return live.toString();
  }, { target: pageNumber, count: length });
  await page.mouse.up();
  expect(selection.length).toBeGreaterThanOrEqual(length);
  await page.getByTestId('quote-selection').click();
  const chips = destination.getByTestId('quote-chip');
  await expect(chips).toHaveCount(before + 1);
  return selection.replace(/\s+/g, ' ').trim();
}

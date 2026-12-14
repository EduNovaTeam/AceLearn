import { expect, test, type Page } from '@playwright/test';
import { lesson } from './fixtures';
import { resetLearningData, sessionRow, uploadDocument } from './support';

async function settings(page: Page) {
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByTestId('settings-tab-personalization').click();
}

test.beforeEach(async ({ page }) => {
  await resetLearningData(page);
  await page.goto('/');
});

test('left and top tabs keep actions at opposite ends, reorder persistently and reveal without resizing content', async ({ page }) => {
  for (const name of ['Alpha.pdf', 'Beta.pdf', 'Gamma.pdf']) {
    if (!page.url().endsWith('/')) {
      await page.getByRole('button', { name: '新建会话', exact: true }).click();
      await expect(page.getByTestId('upload-dragger')).toBeVisible();
    }
    await uploadDocument(page, { name, mimeType: 'application/pdf', buffer: await lesson(false, name) });
  }
  const create = page.getByRole('button', { name: '新建会话', exact: true });
  const search = page.getByTestId('sidebar-search');
  const gear = page.getByTestId('sidebar-settings');
  const first = sessionRow(page, 'Alpha.pdf');
  const savedPinned = async () => (await (await page.request.get('/api/learning/state')).json()).settings.sidebarPinned;
  await expect(page.getByTestId('sidebar-autohide')).toHaveCount(0);
  await page.keyboard.press('Control+b');
  await expect(page.getByTestId('sidebar-slot')).toHaveCSS('width', '240px');
  await expect(page.locator('aside.sidebar')).toHaveCSS('backdrop-filter', 'none');
  expect(await savedPinned()).toBe(true);
  expect((await create.boundingBox())!.y).toBeLessThan((await first.boundingBox())!.y);
  expect((await search.boundingBox())!.y).toBeLessThan((await first.boundingBox())!.y);
  expect((await gear.boundingBox())!.y).toBeGreaterThan((await sessionRow(page, 'Gamma.pdf').boundingBox())!.y);
  await page.screenshot({ path: 'test-results/navigation-left.png', fullPage: true });

  await settings(page);
  await page.getByTestId('settings-navigation-position').click();
  await page.getByText('顶部栏', { exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('sidebar-slot')).toHaveCSS('height', '52px');
  await expect(page.getByTestId('sidebar-autohide')).toHaveCount(0);
  expect((await page.locator('.brand-logo').boundingBox())!.x).toBeLessThan((await create.boundingBox())!.x);
  expect((await create.boundingBox())!.x).toBeLessThan((await first.boundingBox())!.x);
  expect((await search.boundingBox())!.x).toBeLessThan((await first.boundingBox())!.x);
  expect((await gear.boundingBox())!.x).toBeGreaterThan((await sessionRow(page, 'Gamma.pdf').boundingBox())!.x);
  await sessionRow(page, 'Gamma.pdf').dragTo(first, { targetPosition: { x: 3, y: 12 } });
  await expect.poll(async () => (await (await page.request.get('/api/learning/sessions')).json()).sessions.map((item: { title: string }) => item.title))
    .toEqual(['Gamma.pdf', 'Alpha.pdf', 'Beta.pdf']);
  await page.reload();
  await expect(page.getByTestId('sidebar-slot')).toHaveCSS('height', '52px');
  await expect(page.getByTestId('session-row').first()).toContainText('Gamma.pdf');
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  await page.screenshot({ path: 'test-results/navigation-top.png', fullPage: true });

  await settings(page);
  await expect(page.getByRole('switch', { name: '隐藏工具栏', exact: true })).toBeVisible();
  await page.getByTestId('settings-navigation-autoHide').click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('settings-tab-personalization')).toBeHidden();
  await page.mouse.move(700, 400);
  await expect(page.getByTestId('sidebar-slot')).toHaveCSS('height', '0px');
  await expect.poll(async () => Math.round((await page.locator('aside.sidebar').boundingBox())!.y)).toBe(-52);
  const content = page.locator('.content-region');
  const before = await content.boundingBox();
  await page.mouse.move(600, 1);
  await expect.poll(async () => Math.round((await page.locator('aside.sidebar').boundingBox())!.y)).toBeGreaterThanOrEqual(0);
  expect(await content.boundingBox()).toEqual(before);
  await expect(page.locator('aside.sidebar')).toHaveCSS('background-color', /^rgba\(.*0\.\d+\)$/);
  await expect(page.locator('aside.sidebar')).toHaveCSS('backdrop-filter', /blur\([1-9]/);
  await page.screenshot({ path: 'test-results/navigation-floating.png', fullPage: true });
  await page.mouse.move(700, 400);
  await expect.poll(async () => (await page.locator('aside.sidebar').boundingBox())!.y).toBeLessThan(0);
  await page.keyboard.press('Control+b');
  await expect(create).toBeFocused();
  expect(await content.boundingBox()).toEqual(before);
  expect(await savedPinned()).toBe(false);
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await page.locator('aside.sidebar').boundingBox())!.y).toBeLessThan(0);
});

test('closing the active unused tab selects its neighbour and closing the last returns to upload', async ({ page }) => {
  await uploadDocument(page, { name: 'Alpha.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Alpha') });
  const alpha = page.url();
  await page.getByRole('button', { name: '新建会话', exact: true }).click();
  await expect(page.getByTestId('upload-dragger')).toBeVisible();
  await uploadDocument(page, { name: 'Beta.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Beta') });
  await sessionRow(page, 'Beta.pdf').hover();
  await sessionRow(page, 'Beta.pdf').getByTestId('session-close').click();
  await expect(page).toHaveURL(alpha);
  await expect(sessionRow(page, 'Alpha.pdf')).toHaveClass(/active/);
  await sessionRow(page, 'Alpha.pdf').hover();
  await sessionRow(page, 'Alpha.pdf').getByTestId('session-close').click();
  await expect(page.getByTestId('upload-dragger')).toBeVisible();
  await expect(page.getByTestId('session-row')).toHaveCount(0);
});

test('courseware fades only on overflowing edges, vertically on the left and horizontally on top', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const strip = page.getByTestId('session-tabs');
  for (let i = 0; i < 7; i++) {
    if (i) await page.getByTestId('sidebar-new-chat').click();
    await uploadDocument(page, {
      name: `第 ${i + 1} 章 · 采样与信号重建的课程讲义.md`, mimeType: 'text/markdown', buffer: Buffer.from('# Sample'),
    });
  }
  for (const top of [false, true]) {
    await page.setViewportSize({ width: 1680, height: 830 });
    if (top) {
      await settings(page);
      await page.getByTestId('settings-navigation-position').click();
      await page.getByText('顶部栏', { exact: true }).click();
      await page.keyboard.press('Escape');
      await expect(strip).toHaveAttribute('aria-orientation', 'horizontal');
    }
    await expect(strip).toHaveCSS('mask-image', 'none');
    await page.setViewportSize(top ? { width: 920, height: 680 } : { width: 1050, height: 385 });
    for (const fraction of [0, 0.5, 1]) {
      await strip.evaluate((el, { top, fraction }) => {
        if (top) el.scrollLeft = fraction * (el.scrollWidth - el.clientWidth);
        else el.scrollTop = fraction * (el.scrollHeight - el.clientHeight);
      }, { top, fraction });
      await expect.poll(() => strip.evaluate(el => {
        const style = getComputedStyle(el);
        return [style.maskImage.includes('linear-gradient'), style.maskImage.includes('to right'),
          !!style.getPropertyValue('--fade-start'), !!style.getPropertyValue('--fade-end')];
      })).toEqual([true, top, fraction > 0, fraction < 1]);
      await expect(page.getByTestId('sidebar-settings')).toHaveCSS('mask-image', 'none');
    }
    await page.setViewportSize({ width: 1680, height: 830 });
    await expect(strip).toHaveCSS('mask-image', 'none');
  }
});

for (const position of ['left', 'top'] as const) {
  test(`${position} drag previews the final gap, reverses, cancels and saves without selecting a tab`, async ({ page }) => {
    const names = ['A.md', 'Longer courseware title.md', 'C.md'];
    for (const name of names) {
      if (name !== names[0]) await page.getByTestId('sidebar-new-chat').click();
      await uploadDocument(page, { name, mimeType: 'text/markdown', buffer: Buffer.from('# Sample') });
    }
    const active = page.url();
    if (position === 'top') {
      await settings(page);
      await page.getByTestId('settings-navigation-position').click();
      await page.getByText('顶部栏', { exact: true }).click();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('sidebar-slot')).toHaveCSS('height', '52px');
    }
    await page.evaluate(async () => { await document.fonts.ready; });
    const row = (index: number) => sessionRow(page, names[index]);
    const point = async (index: number, ratio: number) => {
      const box = (await row(index).boundingBox())!;
      return { x: box.x + box.width * (position === 'top' ? ratio : 0.5), y: box.y + box.height * (position === 'left' ? ratio : 0.5) };
    };
    const move = (p: { x: number; y: number }) => page.mouse.move(p.x, p.y, { steps: 6 });
    const saved = async () => (await (await page.request.get('/api/learning/sessions')).json()).sessions.map((item: { title: string }) => item.title);
    const start = await point(0, 0.5), near = await point(2, 0.15), far = await point(2, 0.85);
    await move(start);
    await page.mouse.down();
    await move(far);
    await expect(row(2)).toHaveClass(/displaced/);
    await move(near);
    await expect(row(2)).not.toHaveClass(/displaced/);
    await expect(row(1)).toHaveClass(/displaced/);
    await expect(row(0).getByTestId('session-close')).toHaveCSS('opacity', '0');
    // The grabbed tab needs a ring of its own even when pointer input hides keyboard focus.
    await expect(row(0)).toHaveCSS('outline-width', '2px');
    await expect(row(0)).not.toHaveCSS('box-shadow', 'none');
    await expect(row(2)).toHaveCSS('outline-width', '1px');
    const selectedShadow = await row(2).evaluate(el => getComputedStyle(el).boxShadow);
    await expect(row(0)).not.toHaveCSS('box-shadow', selectedShadow);
    expect(await saved()).toEqual(names);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(page.locator('.session-tab.displaced')).toHaveCount(0);
    await expect(row(0)).toHaveCSS('box-shadow', 'none');
    expect(await saved()).toEqual(names);
    await move(start);
    await page.mouse.down();
    await move(near);
    await page.getByTestId('session-tabs').screenshot({ path: `test-results/drag-${position}.png` });
    await page.mouse.up();
    await expect.poll(saved).toEqual([names[1], names[0], names[2]]);
    await expect(row(0).getByRole('tab')).toBeEnabled();
    await move(await point(0, 0.5));
    await page.mouse.down();
    await move(await point(1, 0.1));
    await page.mouse.up();
    await expect.poll(saved).toEqual(names);
    await expect(page).toHaveURL(active);
    await expect(row(0).getByRole('tab')).toBeEnabled();
    await move(start);
    await page.mouse.down();
    await move(far);
    await page.mouse.move(800, 500);
    await page.mouse.up();
    await expect(page).toHaveURL(active);
    expect(await saved()).toEqual(names);
  });

  test(`${position} tabs reveal an internal close button and fade the title without changing width`, async ({ page }) => {
    const name = 'zen-browser-desktop-courseware-tabs-and-close-button-hover.md';
    await uploadDocument(page, { name, mimeType: 'text/markdown', buffer: Buffer.from('# Courseware\n\nA small local document.\n') });
    if (position === 'top') {
      await settings(page);
      await page.getByTestId('settings-navigation-position').click();
      await page.getByText('顶部栏', { exact: true }).click();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('settings-tab-personalization')).toBeHidden();
    }
    await page.evaluate(async () => { await document.fonts.ready; });
    const row = sessionRow(page, name);
    const close = row.getByTestId('session-close');
    const title = row.locator('.session-title');
    await page.mouse.move(900, 500);
    await expect(close).toHaveCSS('opacity', '0');
    await expect(close).toHaveCSS('pointer-events', 'none');
    await expect(row).toHaveCSS('outline-width', '1px');
    await expect(row).toHaveCSS('background-color', /^rgba\(.*0\.\d+\)$/);
    const idleShadow = await row.evaluate(el => getComputedStyle(el).boxShadow);
    expect(idleShadow).not.toBe('none');
    const room = await row.evaluate(tab => {
      const strip = tab.parentElement!.getBoundingClientRect(), face = tab.getBoundingClientRect();
      return Math.min(face.top - strip.top, strip.bottom - face.bottom);
    });
    expect(room).toBeGreaterThanOrEqual(4);
    const before = (await row.boundingBox())!;
    const titleBefore = await title.boundingBox();
    const idleMask = await title.evaluate(element => getComputedStyle(element).maskImage);
    expect(idleMask).toContain('linear-gradient');
    await row.screenshot({ path: `test-results/tab-close-${position}-idle.png` });
    await row.hover();
    await expect(close).toHaveCSS('opacity', '1');
    await expect(row).toHaveCSS('box-shadow', idleShadow);
    const after = (await row.boundingBox())!;
    const button = (await close.boundingBox())!;
    expect(after).toEqual(before);
    expect(await title.boundingBox()).toEqual(titleBefore);
    expect(after.x + after.width - button.x - button.width).toBeCloseTo(6, 1);
    expect(button.y).toBeGreaterThanOrEqual(after.y);
    expect(button.y + button.height).toBeLessThanOrEqual(after.y + after.height);
    expect(await title.evaluate(element => getComputedStyle(element).maskImage)).not.toBe(idleMask);
    await row.screenshot({ path: `test-results/tab-close-${position}-hover.png` });
    await page.mouse.move(900, 500);
    await expect(close).toHaveCSS('opacity', '0');
    expect(await row.boundingBox()).toEqual(before);
    expect(await title.evaluate(element => getComputedStyle(element).maskImage)).toBe(idleMask);
    await row.getByRole('tab').focus();
    await page.keyboard.press('Tab');
    await expect(close).toBeFocused();
    await expect(close).toHaveCSS('opacity', '1');
    expect(await row.boundingBox()).toEqual(before);
  });
}

import { expect, test, type Page } from '@playwright/test';
import { PDFDocument, PDFName, PDFString, degrees } from 'pdf-lib';
import { pageOffsetFromCentre, previewState, resetLearningData, uploadDocument } from './support';

/** Real PDF objects: nested bookmarks, a name tree, link hotspots, a note, an AcroForm and an OCG. */
async function documentFile(openAtEnd = false) {
  const pdf = await PDFDocument.create();
  const { context: ctx, catalog } = pdf;
  const first = pdf.addPage([500, 700]);
  const middle = pdf.addPage([500, 1600]);
  const last = pdf.addPage([700, 500]);
  last.setRotation(degrees(90));
  first.drawText('Contents', { x: 52, y: 616, size: 24 });
  middle.drawText('Target paragraph', { x: 54, y: 790, size: 18 });
  last.drawText('Return to contents', { x: 90, y: 355, size: 18 });
  const title = PDFString.of('chapter');
  const target = ctx.obj([middle.ref, 'XYZ', 0, 820, null]);
  const root = ctx.obj({ Type: 'Outlines', Count: 2 });
  const rootRef = ctx.register(root);
  const parent = ctx.obj({ Title: PDFString.of('Contents'), Parent: rootRef, Count: 1, Dest: [first.ref, 'Fit'] });
  const parentRef = ctx.register(parent);
  const leaf = ctx.register(ctx.obj({ Title: PDFString.of('Section two'), Parent: parentRef, A: { S: 'GoTo', D: title } }));
  for (const key of ['First', 'Last']) {
    root.set(PDFName.of(key), parentRef);
    parent.set(PDFName.of(key), leaf);
  }
  catalog.set(PDFName.of('Outlines'), rootRef);
  catalog.set(PDFName.of('Names'), ctx.obj({ Dests: { Names: [title, target] } }));
  catalog.set(PDFName.of('PageLabels'), ctx.obj({ Nums: [0, { S: 'r' }] }));
  if (openAtEnd) catalog.set(PDFName.of('OpenAction'), ctx.obj([last.ref, 'Fit']));
  const link = (y: number, action: object) => ctx.register(ctx.obj({
    Type: 'Annot', Subtype: 'Link', Rect: [50, y, 250, y + 30], Border: [0, 0, 0], ...action,
  }));
  first.node.addAnnot(link(608, { Dest: title }));
  first.node.addAnnot(link(545, { A: { S: 'Named', N: 'LastPage' } }));
  first.node.addAnnot(link(490, { A: { S: 'URI', URI: PDFString.of('https://example.org/lesson') } }));
  first.node.addAnnot(link(435, { Dest: PDFString.of('missing') }));
  first.node.addAnnot(link(380, { A: { S: 'URI', URI: PDFString.of('file:///unrelated.pdf') } }));
  first.node.addAnnot(ctx.register(ctx.obj({
    Type: 'Annot', Subtype: 'Text', Rect: [52, 330, 76, 354], Name: 'Note', Contents: PDFString.of('Read this note'),
  })));
  last.node.addAnnot(link(348, { Dest: [first.ref, 'FitH', 700] }));
  const form = pdf.getForm();
  form.createTextField('answer').addToPage(first, { x: 80, y: 235, width: 180, height: 26 });
  form.createCheckBox('reviewed').addToPage(first, { x: 282, y: 236, width: 24, height: 24 });
  const layer = ctx.register(ctx.obj({ Type: 'OCG', Name: PDFString.of('Solution') }));
  catalog.set(PDFName.of('OCProperties'), ctx.obj({ OCGs: [layer], D: { Order: [layer], ON: [layer] } }));
  first.node.Resources()!.set(PDFName.of('Properties'), ctx.obj({ Answer: layer }));
  first.node.addContentStream(ctx.register(ctx.stream('/OC /Answer BDC q 1 0 0 rg 60 130 90 60 re f Q EMC')));
  await pdf.attach(Buffer.from('lesson attachment'), 'notes.txt', { mimeType: 'text/plain' });
  return { name: 'outline.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) };
}

const first = (page: Page) => page.locator('.pdf-page[data-page-number="1"]:not(.is-translation)');
const links = (page: Page) => first(page).locator('.linkAnnotation a[href]');
const focus = (page: Page, number: number) => expect(page.getByTestId('page-focus')).toHaveAttribute('data-page', String(number));
async function targetVisible(page: Page) {
  await focus(page, 2);
  const paragraph = page.locator('.pdf-text-layer span').filter({ hasText: 'Target paragraph' });
  await expect(paragraph).toBeInViewport();
  await expect.poll(async () => {
    const top = (await paragraph.boundingBox())!.y - (await page.getByTestId('document-preview').boundingBox())!.y;
    return top > 45 && top < 140;
  }).toBe(true);
  await expect(page.getByTestId('page-explanation')).toHaveAttribute('data-page', '2');
}

test.beforeEach(async ({ page }) => {
  await resetLearningData(page);
  await page.request.get('http://127.0.0.1:4010/reset');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
});

test('nested outline and on-page links resolve named positions, preserve history and ignore broken targets', async ({ page }) => {
  await uploadDocument(page, await documentFile());
  const navigation = page.getByTestId('pdf-outline-toggle');
  const find = page.getByTestId('pdf-find-toggle');
  const zoom = page.getByTestId('document-zoom');
  const ordered = async () => {
    const [list, search, reset] = await Promise.all([navigation.boundingBox(), find.boundingBox(), zoom.boundingBox()]);
    return list && search && reset && list.x + list.width < search.x && search.x + search.width < reset.x;
  };
  await expect.poll(ordered).toBe(true);
  const before = await previewState(page);
  await navigation.click();
  const menu = page.getByTestId('pdf-navigation');
  const child = menu.getByText('Section two');
  await expect(child).toBeVisible();
  await menu.getByRole('button', { name: '收起「Contents」' }).click();
  await expect(child).toBeHidden();
  await menu.getByRole('button', { name: '展开「Contents」' }).click();
  await menu.screenshot({ path: 'test-results/pdf-outline.png' });
  await child.click();
  await targetVisible(page);
  await expect.poll(ordered).toBe(true);
  await page.getByTestId('pdf-back').click();
  await focus(page, 1);
  await expect.poll(async () => (await previewState(page)).scrollTop).toBe(before.scrollTop);
  await page.getByTestId('pdf-forward').click();
  await targetVisible(page);
  await page.getByTestId('pdf-back').click();
  await expect(links(page)).toHaveCount(4);
  const web = links(page).nth(2);
  await expect(web).toHaveAttribute('href', 'https://example.org/lesson');
  await expect(web).toHaveAttribute('target', '_blank');
  await expect(web).toHaveAttribute('rel', /noopener/);
  await links(page).nth(3).click();
  await expect(page.getByText('文档中的跳转目标无效。')).toBeVisible();
  await focus(page, 1);
  await links(page).first().click();
  await targetVisible(page);
  await expect(page.getByTestId('pdf-forward')).toBeDisabled();
  expect((await (await page.request.get('http://127.0.0.1:4010/state')).json()).requests).toEqual([]);
});

test('label and named actions reach a rotated page; the rotated hotspot returns to page one', async ({ page }) => {
  await uploadDocument(page, await documentFile());
  await links(page).nth(1).click();
  await focus(page, 3);
  await expect(page.getByTestId('pdf-page-label')).toContainText('iii');
  const hotspot = page.locator('[data-page-number="3"] .linkAnnotation a');
  await expect(hotspot).toBeVisible();
  const rect = (await hotspot.boundingBox())!;
  expect(rect.height).toBeGreaterThan(rect.width * 4);
  await hotspot.click();
  await focus(page, 1);
  await page.keyboard.press('ControlOrMeta+g');
  const input = page.getByTestId('page-indicator-input').locator('input');
  await input.fill('iii');
  await input.press('Enter');
  await focus(page, 3);
  await expect.poll(async () => Math.abs(await pageOffsetFromCentre(page, 3))).toBeLessThan(2);
});

test('document open action applies to a new upload, not on restoring a different reading position', async ({ page }) => {
  await uploadDocument(page, await documentFile(true));
  await focus(page, 3);
  await page.keyboard.press('Home');
  await focus(page, 1);
  const id = page.url().split('/').at(-1);
  await expect.poll(async () => (await (await page.request.get(`/api/learning/sessions/${id}`)).json()).workspace.currentPage).toBe(1);
  await page.reload();
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  await focus(page, 1);
});

test('notes, optional content and form fields survive zoom; attachments and filled forms save as separate files', async ({ page }) => {
  await uploadDocument(page, await documentFile());
  const source = first(page);
  const note = source.locator('.textAnnotation img');
  await expect.poll(() => note.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await note.hover();
  await expect(source.locator('.popup')).toContainText('Read this note');
  await expect(source.locator('.popup')).toBeInViewport();
  const answer = source.locator('input[name="answer"]');
  await answer.fill('Local answer');
  await source.locator('.checkBox input').check();
  await page.getByTestId('document-zoom').click();
  await page.keyboard.press('ControlOrMeta+=');
  await expect(page.getByTestId('document-zoom')).toHaveText('110%');
  const red = () => source.locator('canvas.pdf-page-canvas').evaluate((node: HTMLCanvasElement) => {
    const [r, g, b] = node.getContext('2d')!.getImageData(node.width * 0.2, node.height * 0.77, 1, 1).data;
    return r > 230 && g < 40 && b < 40;
  });
  await expect.poll(red).toBe(true);
  await page.getByTestId('pdf-outline-toggle').click();
  await page.getByTestId('pdf-layers-tab').click();
  const solution = page.getByText('Solution', { exact: true });
  await solution.click();
  await expect.poll(red).toBe(false);
  await solution.click();
  await expect.poll(red).toBe(true);
  await expect(answer).toHaveValue('Local answer');
  await expect(source.locator('.checkBox input')).toBeChecked();
  await page.getByTestId('pdf-attachments-tab').click();
  const download = async (id: string) => {
    const pending = page.waitForEvent('download');
    await page.getByTestId(id).click();
    const file = await pending;
    const chunks: Buffer[] = [];
    for await (const chunk of await file.createReadStream()) chunks.push(chunk);
    return { name: file.suggestedFilename(), bytes: Buffer.concat(chunks) };
  };
  expect(await download('pdf-attachment')).toEqual({ name: 'notes.txt', bytes: Buffer.from('lesson attachment') });
  const saved = await download('pdf-save-form');
  expect(saved.name).toBe('outline-filled.pdf');
  const filled = (await PDFDocument.load(saved.bytes)).getForm();
  expect(filled.getTextField('answer').getText()).toBe('Local answer');
  expect(filled.getCheckBox('reviewed').isChecked()).toBe(true);
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(answer).toHaveValue('');
  await expect(source.locator('.checkBox input')).not.toBeChecked();
});

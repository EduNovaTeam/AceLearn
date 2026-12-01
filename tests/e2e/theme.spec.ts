import { crc32 } from 'node:zlib';
import { expect, test, type Page } from '@playwright/test';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { chartPng } from './fixtures';
import { E2E_BASE_URL, resetLearningData, uploadDocument } from './support';

const SAME_ORIGIN = { Origin: E2E_BASE_URL };
const PROVIDER_URL = 'http://127.0.0.1:4010';
/** Rosé Pine Moon: page colour (surface) and text colour. */
const PAPER = [42, 39, 63];
const INK = [224, 222, 244];
const A4: [number, number] = [595, 842];
type Rgb = [number, number, number];

/**
 * Page 1: white with a red block, black text and a small chart picture; page 2: dark design (full-page dark block);
 * page 3: a chart picture covering most of the page.
 */
async function colourLesson(): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const chart = await pdf.embedPng(chartPng());
  const first = pdf.addPage(A4);
  first.drawRectangle({ x: 60, y: 600, width: 140, height: 60, color: rgb(1, 0, 0) });
  first.drawText('Colour lesson', { x: 60, y: 760, size: 24, font, color: rgb(0, 0, 0) });
  first.drawImage(chart, { x: 300, y: 300, width: 160, height: 100 });
  const second = pdf.addPage(A4);
  second.drawRectangle({ x: 0, y: 0, width: A4[0], height: A4[1], color: rgb(0.1, 0.12, 0.15) });
  second.drawText('Dark design', { x: 60, y: 760, size: 24, font, color: rgb(1, 1, 1) });
  const third = pdf.addPage(A4);
  third.drawImage(chart, { x: 20, y: 40, width: 555, height: 760 });
  return Buffer.from(await pdf.save());
}

/** A stored (uncompressed) zip. */
function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [], centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text), path = Buffer.from(name), crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(path.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(path.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, path, data);
    centrals.push(central, path);
    offset += local.length + path.length + data.length;
  }
  const directory = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/** One Word page: a red heading and black body text. */
function colourDocx(): Buffer {
  const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  return zip({
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${w}"><w:body>`
      + '<w:p><w:r><w:rPr><w:color w:val="CC0000"/><w:sz w:val="48"/></w:rPr><w:t>Red heading</w:t></w:r></w:p>'
      + '<w:p><w:r><w:rPr><w:color w:val="000000"/></w:rPr><w:t>Plain body text of the colour lesson.</w:t></w:r></w:p>'
      + '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>'
      + '</w:body></w:document>',
  });
}

const parse = (value: string): Rgb => value.match(/\d+/g)!.slice(0, 3).map(Number) as Rgb;
const near = (actual: Rgb, expected: number[], tolerance = 6) => actual.every((value, index) => Math.abs(value - expected[index]) <= tolerance);

/** Pixel of a PDF page canvas at PDF coordinates (origin bottom-left, A4 points). */
function pdfPixel(page: Page, pageNumber: number, x: number, y: number): Promise<Rgb> {
  return page.evaluate(({ pageNumber, x, y }) => {
    const canvas = document.querySelector(`.pdf-page[data-page-number="${pageNumber}"]:not(.is-translation) canvas`) as HTMLCanvasElement;
    const data = canvas.getContext('2d')!.getImageData(Math.round((x / 595) * canvas.width), Math.round((1 - y / 842) * canvas.height), 1, 1).data;
    return [data[0], data[1], data[2]] as [number, number, number];
  }, { pageNumber, x, y });
}

/** Pixel of the page image the model received with the latest explanation, at fractions of its size. */
async function modelPixel(page: Page, fx: number, fy: number): Promise<Rgb> {
  const { requests } = await (await page.request.get(`${PROVIDER_URL}/state`)).json();
  const parts = requests.at(-1).messages.at(-1).content as { type: string; image_url?: { url: string } }[];
  const url = parts.find(part => part.type === 'image_url')!.image_url!.url;
  return page.evaluate(async ({ url, fx, fy }) => {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    const data = context.getImageData(Math.round(fx * canvas.width), Math.round(fy * canvas.height), 1, 1).data;
    return [data[0], data[1], data[2]] as [number, number, number];
  }, { url, fx, fy });
}

/** Darkest pixel of the model's page image and its strongest red (red channel minus the others). */
async function modelInk(page: Page): Promise<{ darkest: number; reddest: number }> {
  const { requests } = await (await page.request.get(`${PROVIDER_URL}/state`)).json();
  const parts = requests.at(-1).messages.at(-1).content as { type: string; image_url?: { url: string } }[];
  const url = parts.find(part => part.type === 'image_url')!.image_url!.url;
  return page.evaluate(async (url) => {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let darkest = 255, reddest = -255;
    for (let index = 0; index < data.length; index += 4) {
      darkest = Math.min(darkest, Math.max(data[index], data[index + 1], data[index + 2]));
      reddest = Math.max(reddest, data[index] - Math.max(data[index + 1], data[index + 2]));
    }
    return { darkest, reddest };
  }, url);
}

async function explainFirstPage(page: Page): Promise<void> {
  await page.getByTestId('explanation-start').click();
  await expect(page.getByTestId('page-explanation').getByTestId('explanation-message')).toHaveAttribute('data-status', 'completed', { timeout: 15_000 });
}

async function switchThemedDocuments(page: Page): Promise<void> {
  await page.getByRole('button', { name: '设置' }).click();
  await page.getByTestId('settings-tab-personalization').click();
  await expect(page.getByTestId('settings-beta')).toHaveText('BETA');
  await page.getByTestId('settings-reading-themedDocuments').click();
  await page.keyboard.press('Escape');
}

test.beforeEach(async ({ page }) => {
  await resetLearningData(page);
  await page.request.get(`${PROVIDER_URL}/reset`);
  expect((await page.request.put('/api/settings', { headers: SAME_ORIGIN, data: { theme: 'rose-pine-moon', reading: { themedDocuments: true } } })).ok()).toBe(true);
  await page.goto('/');
});

test.afterEach(async ({ page }) => {
  await page.request.put('/api/settings', { headers: SAME_ORIGIN, data: { theme: 'rose-pine-dawn', reading: { themedDocuments: false } } });
});

test('PDF pages take the theme colours; small pictures and dark pages keep theirs, the model gets the original page', async ({ page }) => {
  await uploadDocument(page, { name: '配色.pdf', mimeType: 'application/pdf', buffer: await colourLesson() });
  const themed = (pageNumber: number) => page.locator(`.pdf-page[data-page-number="${pageNumber}"]`);
  await expect(themed(1)).toHaveAttribute('data-courseware-theme', 'themed');
  await expect(themed(2)).toHaveAttribute('data-courseware-theme', 'original');
  await expect(themed(3)).toHaveAttribute('data-courseware-theme', 'themed');

  // White → the theme's page colour; red stays red, now lighter than the page; the small chart keeps white and green.
  expect(near(await pdfPixel(page, 1, 20, 20), PAPER)).toBe(true);
  const red = await pdfPixel(page, 1, 130, 630);
  expect(red[0]).toBeGreaterThan(red[1] + 60);
  expect(red[0]).toBeGreaterThan(red[2] + 40);
  expect(near(await pdfPixel(page, 1, 305, 395), [255, 255, 255])).toBe(true);
  expect(near(await pdfPixel(page, 1, 328, 326), [40, 140, 105], 12)).toBe(true);
  // The dark page stays as designed; the picture covering most of page 3 follows the theme.
  expect(near(await pdfPixel(page, 2, 300, 400), [26, 31, 38])).toBe(true);
  expect(near(await pdfPixel(page, 3, 297, 724), PAPER)).toBe(true);

  // The explanation's page image is rendered separately in the original colours.
  await explainFirstPage(page);
  expect(near(await modelPixel(page, 20 / 595, 20 / 842), [255, 255, 255], 10)).toBe(true);
  const ink = await modelInk(page);
  expect(ink.darkest).toBeLessThan(60);
  expect(ink.reddest).toBeGreaterThan(200);

  // Turning the setting off in 「设置 → 个性化」 redraws the pages in their own colours at once.
  await switchThemedDocuments(page);
  await expect(themed(1)).not.toHaveAttribute('data-courseware-theme', /.+/);
  expect(near(await pdfPixel(page, 1, 20, 20), [255, 255, 255])).toBe(true);
});

test('Word pages and their translation are recoloured in place and restored when the setting is turned off; the model gets the original page', async ({ page }) => {
  await uploadDocument(page, {
    name: '配色.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: colourDocx(),
  });
  const sheet = page.locator('.office-frame section.docx').first();
  await expect(sheet).toHaveAttribute('data-courseware-theme', 'themed');
  const colour = (text: string, root = '.office-frame:not(.office-translation-frame)') =>
    page.locator(`${root} span`, { hasText: text }).first().evaluate(element => getComputedStyle(element).color);
  expect(near(parse(await sheet.evaluate(element => getComputedStyle(element).backgroundColor)), PAPER, 2)).toBe(true);
  expect(near(parse(await colour('Plain body')), INK, 2)).toBe(true);
  const red = parse(await colour('Red heading'));
  expect(red[0]).toBeGreaterThan(red[1] + 60);
  expect(red[0]).toBeGreaterThan(130);

  await explainFirstPage(page);
  // The model's page image keeps the original colours: white paper, black body text, a deep red heading.
  expect(near(await modelPixel(page, 0.03, 0.03), [255, 255, 255], 10)).toBe(true);
  const ink = await modelInk(page);
  expect(ink.darkest).toBeLessThan(60);
  expect(ink.reddest).toBeGreaterThan(150);

  // The translated copy follows the theme too.
  await page.getByTestId('translate-toggle').click();
  const copy = page.getByTestId('office-translation');
  await expect(copy).toContainText('【译】Plain body text');
  await expect(copy.locator('section.docx').first()).toHaveAttribute('data-courseware-theme', 'themed');
  expect(near(parse(await colour('【译】Plain body', '[data-testid="office-translation"]')), INK, 2)).toBe(true);

  await switchThemedDocuments(page);
  await expect(copy.locator('section.docx').first()).not.toHaveAttribute('data-courseware-theme', /.+/);
  expect(parse(await colour('【译】Plain body', '[data-testid="office-translation"]'))).toEqual([0, 0, 0]);
  await page.getByTestId('translate-toggle').click();
  await expect(sheet).not.toHaveAttribute('data-courseware-theme', /.+/);
  expect(parse(await colour('Red heading'))).toEqual([204, 0, 0]);
  expect(parse(await sheet.evaluate(element => getComputedStyle(element).backgroundColor))).toEqual([255, 255, 255]);
});

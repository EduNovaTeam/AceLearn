import { PDFDocument, StandardFonts, rgb, PDFName, PDFString, PDFHexString, beginText, endText, setFontAndSize, moveText, showText } from 'pdf-lib';
import { deflateSync } from 'node:zlib';
function crc32(bytes: Buffer) {
  let crc = 0xffffffff;
  for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0); }
  return (crc ^ 0xffffffff) >>> 0;
}
function pngChunk(type: string, data: Buffer) {
  const label = Buffer.from(type), length = Buffer.alloc(4), crc = Buffer.alloc(4);
  length.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(Buffer.concat([label, data])));
  return Buffer.concat([length, label, data, crc]);
}
/** A 160×100 bar chart on white (RGB PNG). */
export function chartPng() {
  const width = 160, height = 100, rows = Buffer.alloc((width * 3 + 1) * height, 255);
  for (let y = 0; y < height; y++) {
    rows[y * (width * 3 + 1)] = 0;
    for (let x = 0; x < width; x++) {
      const bar = x >= 20 && x < 140 && x % 24 < 16 && y >= 80 - (Math.floor((x - 20) / 24) + 1) * 12 && y < 80;
      if (bar || ((x === 12 || y === 80) && x >= 12 && y <= 80)) {
        const offset = y * (width * 3 + 1) + 1 + x * 3; rows.set([40, 140, 105], offset);
      }
    }
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(rows)), pngChunk('IEND', Buffer.alloc(0))]);
}
export async function lesson(scanned = false, identity = '', sizes?: [number, number][]) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const descriptor = pdf.context.register(pdf.context.obj({ Type: 'FontDescriptor', FontName: 'STSong-Light', Flags: 6, FontBBox: [-25, -254, 1000, 880], ItalicAngle: 0, Ascent: 880, Descent: -120, CapHeight: 880, StemV: 80 }));
  const descendant = pdf.context.register(pdf.context.obj({ Type: 'Font', Subtype: 'CIDFontType0', BaseFont: 'STSong-Light', FontDescriptor: descriptor, CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('GB1'), Supplement: 4 }, DW: 1000 }));
  const chinese = pdf.context.register(pdf.context.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: 'STSong-Light', Encoding: 'UniGB-UCS2-H', DescendantFonts: [descendant] }));
  const raster = scanned ? await pdf.embedPng(chartPng()) : null;
  for (let number = 1; number <= 3; number++) {
    const page = pdf.addPage(sizes?.[number - 1] ?? [595, 842]);
    if (!scanned) {
      page.node.setFontDictionary(PDFName.of('Chinese'), chinese);
      const title = `课件示例：第${number}页`;
      page.pushOperators(beginText(), setFontAndSize('Chinese', 18), moveText(60, page.getHeight() - 62), showText(PDFHexString.of([...title].map(char => char.charCodeAt(0).toString(16).padStart(4, '0')).join(''))), endText());
      page.drawText(`Lesson ${identity} - Page ${number}`, { x: 60, y: page.getHeight() - 102, size: 24, font });
      page.drawText(number === 1 ? 'Definitions: x and y' : number === 2 ? 'Derivation and prior concepts' : 'Formula: x^2 + y^2', { x: 60, y: page.getHeight() - 162, size: 16, font });
    }
    if (raster) { page.drawImage(raster, { x: 60, y: 420, width: 350, height: 220 }); continue; }
    page.drawLine({ start: { x: 70, y: 420 }, end: { x: 400, y: 420 }, thickness: 2, color: rgb(0.1, 0.4, 0.3) });
    page.drawLine({ start: { x: 70, y: 420 }, end: { x: 70, y: 610 }, thickness: 2 });
    for (let index = 0; index < 5; index++) page.drawRectangle({ x: 100 + index * 55, y: 420, width: 30, height: 35 + index * 25, color: rgb(0.2, 0.6, 0.45) });
  }
  return Buffer.from(await pdf.save());
}

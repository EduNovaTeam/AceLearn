import { crc32 } from 'node:zlib';

/** A stored (uncompressed) zip. */
export function zip(files: Record<string, string>): Buffer {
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

const rels = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
function relationships(...entries: [string, string][]) {
  return '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + entries.map(([kind, target], index) => `<Relationship Id="rId${index + 1}" Type="${rels}/${kind}" Target="${target}"/>`).join('')
    + '</Relationships>';
}
function contentTypes(parts: Record<string, string>) {
  return '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + Object.entries(parts).map(([path, type]) => `<Override PartName="/${path}" ContentType="application/vnd.openxmlformats-officedocument.${type}+xml"/>`).join('')
    + '</Types>';
}

/** A page break and two real Word heading styles on the same page. */
export function wordLesson(headings = true) {
  const p = (text: string, level?: number) => '<w:p>'
    + (headings && level ? `<w:pPr><w:pStyle w:val="Heading${level}"/></w:pPr>` : '')
    + `<w:r><w:t>${text}</w:t></w:r></w:p>`;
  return zip({
    '[Content_Types].xml': contentTypes({ 'word/document.xml': 'wordprocessingml.document.main' }),
    '_rels/.rels': relationships(['officeDocument', 'word/document.xml']),
    'word/document.xml': '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
      + p('开篇', 1) + p('课程中的电磁感应') + '<w:p><w:r><w:br w:type="page"/></w:r></w:p>'
      + p('第二章', 1) + p('正文').repeat(35) + p('磁通量', 2)
      + '<w:p><w:r><w:t>电磁</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>感应</w:t></w:r></w:p>'
      + p('后文').repeat(32) + '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>',
  });
}

/** Put body text before the actual title in drawing order; the second slide has no title placeholder. */
export function slides() {
  const ns = `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${rels}"`;
  const shape = (text: string, title = false) => '<p:sp><p:nvSpPr>'
    + `<p:cNvPr id="${title ? 2 : 3}" name="Text"/><p:cNvSpPr/><p:nvPr>${title ? '<p:ph type="title"/>' : ''}</p:nvPr></p:nvSpPr>`
    + `<p:spPr><a:xfrm><a:off x="600000" y="${title ? 500000 : 1800000}"/><a:ext cx="7500000" cy="850000"/></a:xfrm>`
    + '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p>'
    + text.split('|').map(run => `<a:r><a:rPr sz="2400"/><a:t>${run}</a:t></a:r>`).join('') + '</a:p></p:txBody></p:sp>';
  const slide = (body: string) => `<p:sld ${ns}><p:cSld><p:spTree>${body}</p:spTree></p:cSld></p:sld>`;
  const layout = relationships(['slideLayout', '../slideLayouts/slideLayout1.xml']);
  return zip({
    '[Content_Types].xml': contentTypes({
      'ppt/presentation.xml': 'presentationml.presentation.main', 'ppt/slides/slide1.xml': 'presentationml.slide',
      'ppt/slides/slide2.xml': 'presentationml.slide', 'ppt/slideMasters/slideMaster1.xml': 'presentationml.slideMaster',
      'ppt/slideLayouts/slideLayout1.xml': 'presentationml.slideLayout', 'ppt/theme/theme1.xml': 'theme',
    }),
    '_rels/.rels': relationships(['officeDocument', 'ppt/presentation.xml']),
    'ppt/presentation.xml': `<p:presentation ${ns}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId3"/></p:sldMasterIdLst>`
      + '<p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst>'
      + '<p:sldSz cx="9144000" cy="5143500"/><p:defaultTextStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:defaultTextStyle></p:presentation>',
    'ppt/_rels/presentation.xml.rels': relationships(['slide', 'slides/slide1.xml'], ['slide', 'slides/slide2.xml'], ['slideMaster', 'slideMasters/slideMaster1.xml']),
    'ppt/theme/theme1.xml': `<a:theme ${ns}><a:themeElements><a:clrScheme name="Course"><a:dk1><a:srgbClr val="000000"/></a:dk1></a:clrScheme></a:themeElements></a:theme>`,
    'ppt/slideMasters/slideMaster1.xml': `<p:sldMaster ${ns}><p:cSld><p:spTree/></p:cSld></p:sldMaster>`,
    'ppt/slideMasters/_rels/slideMaster1.xml.rels': relationships(['theme', '../theme/theme1.xml'], ['slideLayout', '../slideLayouts/slideLayout1.xml']),
    'ppt/slideLayouts/slideLayout1.xml': `<p:sldLayout ${ns}><p:cSld><p:spTree/></p:cSld></p:sldLayout>`,
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels': relationships(['slideMaster', '../slideMasters/slideMaster1.xml']),
    'ppt/slides/slide1.xml': slide(shape('Mag|netic field') + shape('Physics |lab', true)),
    'ppt/slides/slide2.xml': slide(shape('Magnetic moment')),
    'ppt/slides/_rels/slide1.xml.rels': layout,
    'ppt/slides/_rels/slide2.xml.rels': layout,
  });
}

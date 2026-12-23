/**
 * A small workbook writer: one right-to-left sheet of text and whole numbers, for an export the
 * browser already holds as CSV. An `.xlsx` is a ZIP of XML parts; these are stored uncompressed,
 * so no library is needed. Text is always an inline STRING cell, never a formula.
 */
export type SheetCell = string | number;

const XML_NS = 'http://schemas.openxmlformats.org';
const CONTENT = 'application/vnd.openxmlformats-officedocument.spreadsheetml';

export const XLSX_TYPE = `${CONTENT}.sheet`;

function escapeXml(text: string): string {
  let out = '';
  for (const char of text) {
    const code = char.charCodeAt(0);
    if (code < 32 && code !== 9 && code !== 10 && code !== 13) continue;
    out += char === '&' ? '&amp;' : char === '<' ? '&lt;' : char === '>' ? '&gt;' : char;
  }
  return out.replaceAll('"', '&quot;');
}

function crc32(bytes: Uint8Array): number {
  let crc = -1;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return ~crc >>> 0;
}

const UTF8_NAMES = 0x0800;
const DOS_1980_01_01 = 33;

function zip(parts: Readonly<Record<string, string>>): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder();
  const files: Uint8Array[] = [];
  const directory: Uint8Array[] = [];
  let offset = 0;
  for (const [path, source] of Object.entries(parts)) {
    const name = encoder.encode(path);
    const data = encoder.encode(source);
    const local = new Uint8Array(30 + name.length);
    const view = new DataView(local.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, UTF8_NAMES, true);
    view.setUint16(12, DOS_1980_01_01, true);
    view.setUint32(14, crc32(data), true);
    view.setUint32(18, data.length, true);
    view.setUint32(22, data.length, true);
    view.setUint16(26, name.length, true);
    local.set(name, 30);
    files.push(local, data);

    const entry = new Uint8Array(46 + name.length);
    const header = new DataView(entry.buffer);
    header.setUint32(0, 0x02014b50, true);
    header.setUint16(4, 20, true);
    entry.set(local.subarray(4, 30), 6);
    header.setUint32(42, offset, true);
    entry.set(name, 46);
    directory.push(entry);
    offset += local.length + data.length;
  }
  const directorySize = directory.reduce((sum, entry) => sum + entry.length, 0);
  const end = new Uint8Array(22);
  const tail = new DataView(end.buffer);
  tail.setUint32(0, 0x06054b50, true);
  tail.setUint16(8, directory.length, true);
  tail.setUint16(10, directory.length, true);
  tail.setUint32(12, directorySize, true);
  tail.setUint32(16, offset, true);

  const out = new Uint8Array(offset + directorySize + end.length);
  let at = 0;
  for (const chunk of [...files, ...directory, end]) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/** The workbook's bytes. The first row is the header. */
export function buildXlsx(
  sheetName: string,
  rows: readonly (readonly SheetCell[])[],
): Uint8Array<ArrayBuffer> {
  const sheet = rows
    .map((row, index) => {
      const cells = row.map((cell, column) => {
        const ref = `${String.fromCharCode(65 + column)}${String(index + 1)}`;
        return typeof cell === 'number' && Number.isSafeInteger(cell)
          ? `<c r="${ref}"><v>${String(cell)}</v></c>`
          : `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(String(cell))}</t></is></c>`;
      });
      return `<row r="${String(index + 1)}">${cells.join('')}</row>`;
    })
    .join('');
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const relationships = `${XML_NS}/package/2006/relationships`;
  const office = `${XML_NS}/officeDocument/2006/relationships`;
  const main = `${XML_NS}/spreadsheetml/2006/main`;
  return zip({
    '[Content_Types].xml': `${head}<Types xmlns="${XML_NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${CONTENT}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${CONTENT}.worksheet+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="${relationships}"><Relationship Id="rId1" Type="${office}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${head}<workbook xmlns="${main}" xmlns:r="${office}"><sheets><sheet name="${escapeXml(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${head}<Relationships xmlns="${relationships}"><Relationship Id="rId1" Type="${office}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    'xl/worksheets/sheet1.xml': `${head}<worksheet xmlns="${main}"><sheetViews><sheetView rightToLeft="1" workbookViewId="0"/></sheetViews><sheetData>${sheet}</sheetData></worksheet>`,
  });
}

/** The rows of a fully quoted CSV, as the server writes its exports. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const source = text.replace(/^\uFEFF/u, '');
  for (let index = 0; index < source.length; index += 1) {
    const char = source.charAt(index);
    if (quoted) {
      if (char !== '"') field += char;
      else if (source.charAt(index + 1) === '"') {
        field += '"';
        index += 1;
      } else quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (char !== '\r') field += char;
  }
  if (field !== '' || row.length > 0) rows.push([...row, field]);
  return rows;
}

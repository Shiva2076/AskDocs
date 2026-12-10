import mammoth from 'mammoth';
import { HTMLElement, parse } from 'node-html-parser';
import { UnreadableFile, type Block, type Parsed } from './types.ts';

const clean = (text: string) => text.replace(/\s+/g, ' ').trim();

function tableBlock(rows: string[][], caption: string): Block {
  const hasHeader = rows.length > 1;
  return { type: 'table', page: null, caption, header: hasHeader ? rows[0]! : null, rows: hasHeader ? rows.slice(1) : rows };
}

export async function parseDocx(data: Buffer): Promise<Parsed> {
  let html: string;
  try {
    // Images are dropped rather than inlined as base64.
    const convertImage = mammoth.images.imgElement(async () => ({ src: '' }));
    html = (await mammoth.convertToHtml({ buffer: data }, { convertImage })).value;
  } catch {
    throw new UnreadableFile('This file is damaged or is not a valid Word document.');
  }
  const blocks: Block[] = [];
  const visit = (node: HTMLElement) => {
    const tag = node.tagName?.toLowerCase();
    if (!tag || ['div', 'ul', 'ol', 'body'].includes(tag)) {
      for (const child of node.childNodes) if (child instanceof HTMLElement) visit(child);
    } else if (tag === 'table') {
      const rows = node.querySelectorAll('tr').map((tr) =>
        tr.childNodes.filter((c) => c instanceof HTMLElement).flatMap((cell) => {
          const span = Math.min(Number(cell.getAttribute('colspan') ?? 1) || 1, 50);
          return Array<string>(span).fill(clean(cell.structuredText));
        }));
      const above = blocks.at(-1);
      const caption = above && above.type !== 'table' && above.text.length < 160 ? above.text : '';
      if (rows.length) blocks.push(tableBlock(rows, caption));
    } else {
      const text = clean(node.structuredText);
      if (text) blocks.push({ type: /^h[1-6]$/.test(tag) ? 'heading' : 'text', page: null, text });
    }
  };
  visit(parse(html));
  if (!blocks.length) throw new UnreadableFile('No readable text found in this document.');
  return { blocks, pageCount: null, warnings: [] };
}

/** RFC 4180: quoted fields may contain commas, doubled quotes and newlines. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const endRow = () => { row.push(clean(field)); rows.push(row); row = []; field = ''; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && !field) quoted = true;
    else if (c === ',') { row.push(clean(field)); field = ''; }
    else if (c === '\n') endRow();
    else field += c;
  }
  endRow();
  return rows.filter((r) => r.some(Boolean));
}

export function parseText(data: Buffer, filename: string): Parsed {
  const utf16 = data[0] === 0xff && data[1] === 0xfe;
  let text: string;
  try {
    text = new TextDecoder(utf16 ? 'utf-16le' : 'utf-8', { fatal: true }).decode(data);
  } catch {
    text = new TextDecoder('windows-1252').decode(data);
  }
  if (text.includes('\0')) throw new UnreadableFile('This does not look like a text file.');
  text = text.replace(/\r\n?/g, '\n');
  if (!text.trim()) throw new UnreadableFile('This file is empty.');
  if (/\.csv$/i.test(filename)) return { blocks: [tableBlock(parseCsv(text), '')], pageCount: null, warnings: [] };

  const blocks: Block[] = [];
  for (const raw of text.split(/\n\s*\n/)) {
    const part = raw.trim();
    if (!part) continue;
    const heading = /^#{1,6}\s+(.+)(?:\n([\s\S]*))?$/.exec(part);
    if (heading) {
      blocks.push({ type: 'heading', page: null, text: clean(heading[1]!) });
      if (heading[2]?.trim()) blocks.push({ type: 'text', page: null, text: heading[2].trim() });
    } else blocks.push({ type: 'text', page: null, text: part });
  }
  return { blocks, pageCount: null, warnings: [] };
}

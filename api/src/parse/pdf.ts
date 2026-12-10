import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { pagesToBlocks, type Item, type Page } from './layout.ts';
import { readRules } from './rules.ts';
import { UnreadableFile, type Parsed } from './types.ts';

const assets = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
const asset = (dir: string) => `${join(assets, dir).replaceAll('\\', '/')}/`;

type TextItem = { str: string; transform: number[]; width: number };
type Viewport = { transform: number[]; width: number; height: number };
type Operators = Parameters<typeof readRules>[0];

/** Positions text and lines with y pointing down, turning sideways tables upright. */
function readPage(raw: TextItem[], ops: Operators, viewport: Viewport): Omit<Page, 'number'> {
  const placed = raw.filter((r) => r.str.trim()).map((r) => {
    const m = pdfjs.Util.transform(viewport.transform, r.transform) as number[];
    const angle = Math.round((Math.atan2(m[1]!, m[0]!) * 180) / Math.PI);
    return { text: r.str, width: r.width, x: m[4]!, y: m[5]!, size: Math.hypot(m[2]!, m[3]!) || 10, angle };
  });
  const weight = new Map<number, number>();
  for (const p of placed) weight.set(p.angle, (weight.get(p.angle) ?? 0) + p.text.length);
  const main = [...weight].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
  const sideways = Math.abs(main) === 90;
  const turn = (x: number, y: number): [number, number] =>
    main === 90 ? [y, viewport.width - x] : main === -90 ? [viewport.height - y, x] : [x, y];

  const items: Item[] = [];
  for (const p of placed) {
    if (Math.abs(p.angle - main) > 2) continue; // diagonal watermarks and margin stamps
    const [x, y] = turn(p.x, p.y);
    // Some generators draw a whole row as one string padded with spaces.
    const perChar = p.width / p.text.length;
    for (const part of p.text.matchAll(/\S+(?:\s{1,2}\S+)*/g)) {
      const x0 = x + part.index * perChar;
      items.push({ text: part[0], x0, x1: x0 + part[0].length * perChar, y, size: p.size });
    }
  }

  let { h, v } = readRules(ops, viewport.transform);
  if (sideways) {
    const across = (a: [number, number], b: [number, number]) => ({ y: a[1], x0: Math.min(a[0], b[0]), x1: Math.max(a[0], b[0]) });
    const down = (a: [number, number], b: [number, number]) => ({ x: a[0], y0: Math.min(a[1], b[1]), y1: Math.max(a[1], b[1]) });
    [h, v] = [v.map((r) => across(turn(r.x, r.y0), turn(r.x, r.y1))), h.map((r) => down(turn(r.x0, r.y), turn(r.x1, r.y)))];
  }
  return {
    items, h, v,
    width: sideways ? viewport.height : viewport.width,
    height: sideways ? viewport.width : viewport.height,
  };
}

const list = (pages: number[]) =>
  pages.slice(0, 12).join(', ') + (pages.length > 12 ? ` and ${pages.length - 12} more` : '');

export async function parsePdf(data: Uint8Array, maxPages: number): Promise<Parsed> {
  const task = pdfjs.getDocument({
    data,
    cMapUrl: asset('cmaps'),
    cMapPacked: true,
    standardFontDataUrl: asset('standard_fonts'),
    wasmUrl: asset('wasm'),
    useSystemFonts: false,
    verbosity: 0,
  });
  let doc;
  try {
    doc = await task.promise;
  } catch (err) {
    if ((err as Error).name === 'PasswordException') {
      throw new UnreadableFile('This PDF is password-protected. Remove the password and upload it again.');
    }
    throw new UnreadableFile('This file is damaged or is not a valid PDF.');
  }
  if (doc.numPages > maxPages) {
    throw new UnreadableFile(`This PDF has ${doc.numPages} pages. The limit is ${maxPages}, so please split it.`);
  }

  const imageOps = new Set<number>([pdfjs.OPS.paintImageXObject, pdfjs.OPS.paintInlineImageXObject, pdfjs.OPS.paintImageMaskXObject]);
  const pages: Page[] = [];
  const unreadable: number[] = [];
  for (let number = 1; number <= doc.numPages; number++) {
    const page = await doc.getPage(number);
    const content = await page.getTextContent();
    const ops = await page.getOperatorList();
    const read = readPage(content.items.filter((i) => 'str' in i) as TextItem[], ops, page.getViewport({ scale: 1 }));
    const text = read.items.map((i) => i.text).join('');
    // Private-use and replacement characters mean the font has no usable text mapping.
    const garbage = (text.match(/[-�\u0000-\u0008]/g) ?? []).length;
    if (garbage > text.length * 0.2) {
      read.items = [];
      unreadable.push(number);
    } else if (text.length < 15 && ops.fnArray.some((op) => imageOps.has(op))) {
      unreadable.push(number); // a picture and almost no text is a scan; no picture is a blank page
    }
    pages.push({ number, ...read });
    page.cleanup();
  }
  await task.destroy();

  const blocks = pagesToBlocks(pages);
  if (!blocks.length || unreadable.length === pages.length) {
    throw new UnreadableFile('No readable text found. This looks like a scan or photo, and scanned pages are not supported yet.');
  }
  const many = unreadable.length > 1;
  const warnings = unreadable.length
    ? [`Page${many ? 's' : ''} ${list(unreadable)} could not be read (probably scanned). Answers will not include anything from ${many ? 'them' : 'it'}.`]
    : [];
  return { blocks, pageCount: pages.length, warnings };
}

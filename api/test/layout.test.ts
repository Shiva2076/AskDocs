import { describe, expect, it } from 'vitest';
import { fitPassages } from '../src/answer.ts';
import { chunkBlocks } from '../src/chunk.ts';
import { isValue, pagesToBlocks, type Item, type Page } from '../src/parse/layout.ts';
import { parseCsv } from '../src/parse/other.ts';
import type { TableBlock } from '../src/parse/types.ts';
import type { Passage } from '../src/search.ts';

const at = (text: string, x: number, y: number, size = 10): Item => ({ text, x0: x, x1: x + text.length * size * 0.5, y, size });
/** Right-aligned, as numbers usually are. */
const right = (text: string, x: number, y: number): Item => ({ text, x0: x - text.length * 5, x1: x, y, size: 10 });
const page = (items: Item[], number = 1): Page => ({ number, width: 600, height: 800, items });
const table = (pages: Page[]) => pagesToBlocks(pages).find((b) => b.type === 'table') as TableBlock;

describe('tables', () => {
  it('keeps a value in its own column when the cells before it are empty', () => {
    const t = table([page([
      at('Plan', 50, 100), right('Basic', 250, 100), right('Plus', 350, 100), right('Max', 450, 100),
      at('Medical', 50, 120), right('10', 250, 120), right('20', 350, 120), right('30', 450, 120),
      at('Dental', 50, 140), right('40', 450, 140),
    ])]);
    expect(t.header).toEqual(['Plan', 'Basic', 'Plus', 'Max']);
    expect(t.rows[1]).toEqual(['Dental', '', '', '40']);
  });

  it('repeats a spanning header over each column it covers', () => {
    const t = table([page([
      at('Region', 50, 80), { text: 'Revenue', x0: 220, x1: 350, y: 80, size: 10 },
      right('2023', 250, 100), right('2024', 350, 100),
      at('North', 50, 120), right('1,200', 250, 120), right('1,350', 350, 120),
      at('South', 50, 140), right('900', 250, 140), right('875', 350, 140),
    ])]);
    expect(t.header).toEqual(['Region', 'Revenue 2023', 'Revenue 2024']);
    expect(t.rows).toEqual([['North', '1,200', '1,350'], ['South', '900', '875']]);
  });

  it('joins wrapped cell text to its row', () => {
    const t = table([page([
      at('Item', 50, 100), at('Description', 200, 100), right('Cost', 450, 100),
      at('A1', 50, 125), at('Annual support and', 200, 125), right('500', 450, 125),
      at('maintenance', 200, 137),
      at('B2', 50, 162), at('Training', 200, 162), right('80', 450, 162),
    ])]);
    expect(t.rows).toEqual([['A1', 'Annual support and maintenance', '500'], ['B2', 'Training', '80']]);
  });

  it('carries the header onto the next page', () => {
    const blocks = pagesToBlocks([
      page([at('Name', 50, 700), right('Fee', 250, 700), at('Ann', 50, 720), right('5', 250, 720)], 1),
      page([at('Bob', 50, 60), right('7', 250, 60), at('Cid', 50, 80), right('9', 250, 80)], 2),
    ]);
    expect(blocks[1]).toMatchObject({ page: 2, continued: true, header: ['Name', 'Fee'], rows: [['Bob', '7'], ['Cid', '9']] });
  });

  it('repeats header, caption and section label in every piece of a long table', () => {
    const rows = [['Operating costs', ''], ...Array.from({ length: 200 }, (_, i) => [`Line item ${i}`, String(i * 100)])];
    const chunks = chunkBlocks([{ type: 'table', page: 3, caption: 'In thousands', header: ['Item', '2024'], rows }]);
    expect(chunks.length).toBeGreaterThan(3);
    for (const c of chunks) expect(c.content).toMatch(/^In thousands\n\| Item \| 2024 \|\n\| Operating costs \| \(blank\) \|/);
  });

  it('uses drawn borders to keep wrapped rows and adjacent tables apart', () => {
    const rule = (y: number) => ({ y, x0: 45, x1: 455 });
    const row = (y: number, n: number) => [at('C-', 50, y), at(String(n), 50, y + 12), at(`Carrier ${n}`, 150, y), right(`${n},500`, 450, y)];
    const blocks = pagesToBlocks([{
      ...page([
        at('Ref', 50, 100), at('Name', 150, 100), right('Fee', 450, 100), ...row(120, 101), ...row(150, 102),
        at('4. Penalties', 50, 200, 12),
        at('Event', 50, 230), right('Charge', 450, 230), at('Late', 50, 250), right('10', 450, 250), at('Lost', 50, 270), right('90', 450, 270),
      ]),
      h: [105, 137, 167, 235, 255, 275].map(rule),
    }]);
    expect(blocks.map((b) => (b.type === 'table' ? b.rows : b.text))).toEqual([
      [['C-101', 'Carrier 101', '101,500'], ['C-102', 'Carrier 102', '102,500']],
      '4. Penalties',
      [['Late', '10'], ['Lost', '90']],
    ]);
  });

  it('never mistakes the last row of a table for a page number', () => {
    const pages = [1, 2, 3, 4].map((n) => page([
      at('Ref', 50, 700), right('Fee', 250, 700), at('A', 50, 720), right('5', 250, 720), at('B', 50, 740), right(String(100 + n), 250, 740),
      at(String(n), 300, 780),
    ], n));
    const values = pagesToBlocks(pages).flatMap((b) => (b.type === 'table' ? b.rows.map((r) => r[1]) : []));
    expect(values).toEqual(['5', '101', '5', '102', '5', '103', '5', '104']);
  });

  it('never loses a short line that sits above a table', () => {
    const [chunk] = chunkBlocks([
      { type: 'heading', page: 1, text: 'Schedule B' },
      { type: 'text', page: 1, text: 'Superseded on 1 May.' },
      { type: 'table', page: 1, caption: 'Superseded on 1 May.', header: ['Item', 'Fee'], rows: [['A', '5']] },
    ]);
    expect(chunk!.content).toContain('Schedule B Superseded on 1 May.');
  });

  it('tells values from labels and years', () => {
    for (const v of ['1,200', '$5.00', '(300)', '12%', '-4']) expect(isValue(v), v).toBe(true);
    for (const v of ['2024', 'North', 'FY 2023', 'Q1', '-']) expect(isValue(v), v).toBe(false);
  });
});

describe('prose', () => {
  it('reads two columns one after the other', () => {
    const items: Item[] = [];
    for (let i = 0; i < 12; i++) {
      items.push(at(`left column line number ${i} with words`, 50, 100 + i * 12));
      items.push(at(`right column line number ${i} with words`, 320, 100 + i * 12));
    }
    const text = pagesToBlocks([page(items)]).map((b) => ('text' in b ? b.text : '')).join(' ');
    expect(text.indexOf('left column line number 11')).toBeGreaterThan(0);
    expect(text.indexOf('left column line number 11')).toBeLessThan(text.indexOf('right column line number 0'));
  });

  it('drops repeated footers but keeps page numbers traceable through chunks', () => {
    const pages = [1, 2, 3, 4, 5].map((n) => page([at(`Clause text for page ${n} goes here.`, 50, 300), at(`Acme Ltd page ${n}`, 50, 780)], n));
    const blocks = pagesToBlocks(pages);
    expect(blocks.filter((b) => 'text' in b && b.text.includes('Acme'))).toHaveLength(1);
    const [chunk] = chunkBlocks(blocks);
    expect(chunk!.pages.map((p) => p.page)).toEqual([1, 2, 3, 4, 5]);
    expect(chunk!.content.slice(chunk!.pages[3]!.start)).toMatch(/^Clause text for page 4/);
  });
});

it('reads quoted CSV fields', () => {
  expect(parseCsv('a,b\n"x, ""y""",2\n')).toEqual([['a', 'b'], ['x, "y"', '2']]);
});

describe('headings', () => {
  it('does not take a list item for a heading when its bullet is drawn larger', () => {
    const blocks = pagesToBlocks([page([
      at('11. Termination', 50, 60, 16),
      at('Employment may end for cause, including:', 50, 90),
      at('•', 50, 110, 12), at('violation of law or policy.', 62, 110),
      at('•', 50, 125, 12), at('gross misconduct.', 62, 125),
      at('You may resign with two months of notice.', 50, 150),
    ])]);
    expect(blocks.filter((b) => b.type === 'heading').map((b) => b.type === 'heading' && b.text)).toEqual(['11. Termination']);
    expect(blocks.map((b) => (b.type === 'table' ? '' : b.text)).join('\n')).toContain('violation of law or policy.');
  });
});

describe('what the model is given', () => {
  const passage = (length: number): Passage =>
    ({ chunkId: '', documentId: '', versionId: '', document: 'a.pdf', heading: null, content: 'x'.repeat(length), pages: [] });

  it('keeps an unrelated clause out of the chunk before it', () => {
    const text = (n: number) => ({ type: 'text' as const, page: 1, text: `Clause ${n} says something of its own. `.repeat(8) });
    const chunks = chunkBlocks([
      { type: 'heading', page: 1, text: '11.3 Forfeiture' }, text(1),
      { type: 'heading', page: 1, text: '11.4 Resignation' }, text(2),
    ]);
    expect(chunks.map((c) => c.heading)).toEqual(['11.3 Forfeiture', '11.4 Resignation']);
  });

  it('takes more passages when they are short, and never exceeds the budget', () => {
    expect(fitPassages(Array.from({ length: 20 }, () => passage(300)))).toHaveLength(20);
    expect(fitPassages(Array.from({ length: 20 }, () => passage(1200)))).toHaveLength(8);
    expect(fitPassages([passage(50_000), passage(10)])).toHaveLength(1);
    expect(fitPassages([])).toEqual([]);
  });
});

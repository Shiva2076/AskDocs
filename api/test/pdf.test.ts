/** A browser-printed report: merged headers, wrapped cells, blanks, two-column prose, page breaks. */
import { readFile } from 'node:fs/promises';
import { beforeAll, expect, it } from 'vitest';
import { chunkBlocks, type Chunk } from '../src/chunk.ts';
import { parsePdf } from '../src/parse/pdf.ts';
import type { Parsed } from '../src/parse/types.ts';

let parsed: Parsed;
let chunks: Chunk[];
beforeAll(async () => {
  parsed = await parsePdf(new Uint8Array(await readFile(new URL('./fixtures/report.pdf', import.meta.url))), 100);
  chunks = chunkBlocks(parsed.blocks);
});

it('keeps every row of a long table whole, including wrapped and blank cells', () => {
  const rows = parsed.blocks.flatMap((b) => (b.type === 'table' && b.header?.[0] === 'Ref' ? b.rows : []));
  expect(rows).toHaveLength(70);
  rows.forEach((row, n) => {
    const i = n + 1;
    expect(row).toEqual([
      `C-${100 + i}`, `Carrier ${i} Ltd`,
      i % 3 ? `Either party on ${30 + i} days written notice`
        : `None before the third anniversary; after that on ${60 + i} days written notice, except where a service credit dispute is open`,
      i % 5 ? (i * 1250).toLocaleString('en-US') : '',
    ]);
  });
});

it('keeps stacked tables and tight columns apart', () => {
  const widths = parsed.blocks.flatMap((b) => (b.type === 'table' ? [b.rows[0]!.length] : []));
  expect(widths.slice(0, 2)).toEqual([6, 4]);
  expect(parsed.blocks.some((b) => b.type === 'heading' && b.text === '3. Contract register')).toBe(true);
});

it('names every column in every chunk of the table', () => {
  for (const c of chunks.filter((c) => c.content.includes('| C-1'))) {
    expect(c.content).toContain('| Ref | Counterparty | Termination rights | Annual fee |');
  }
});

it('combines merged headers and keeps the units with the numbers', () => {
  const chunk = chunks.find((c) => c.content.includes('Adriatic'))!;
  expect(chunk.content).toContain('All amounts in USD thousands.');
  expect(chunk.content).toContain('| Segment | Revenue 2025 | Revenue 2024 | Operating profit 2025 | Operating profit 2024 | Staff |');
  expect(chunk.content).toContain('| Adriatic | (blank) | 3,115 | (blank) | 122 | 0 |');
});

it('reads two-column prose in order', () => {
  expect(chunks[0]!.content).toContain('Northwind operates regional logistics hubs across four territories and reports its results');
});

it('reads bordered, shaded, sparsely ruled and borderless tables alike', async () => {
  const styles = await parsePdf(new Uint8Array(await readFile(new URL('./fixtures/table-styles.pdf', import.meta.url))), 100);
  const rows = styles.blocks.flatMap((b) => (b.type === 'table' ? b.rows : []));
  const expected = Array.from({ length: 12 }, (_, n) => {
    const i = n + 1;
    return [`Item ${i}`, i % 2 ? `Spare part for the model ${i} compressor, supplied with fixings and gasket` : 'Filter',
      i % 3 ? String(i * 11) : '', i % 4 ? (i * 7.5).toFixed(1) : ''];
  });
  // Four tables of twelve. The last borderless row is alone at the end of a page
  // with no line of its own that looks tabular, and is kept as plain text.
  expect(rows).toEqual([...expected, ...expected, ...expected, ...expected.slice(0, 11)]);
  expect(styles.blocks.at(-1)).toMatchObject({ type: 'text', text: 'Item Filter 12' });
});

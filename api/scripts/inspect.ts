// Shows exactly what the app understood from a file: npm run inspect -- path/to/file.pdf
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { chunkBlocks } from '../src/chunk.ts';
import { parseFile } from '../src/parse/index.ts';

const path = process.argv[2]!;
const kind = /\.pdf$/i.test(path) ? 'pdf' : /\.docx$/i.test(path) ? 'docx' : 'text';
const started = performance.now();
const parsed = await parseFile(await readFile(path), kind, basename(path));
const chunks = chunkBlocks(parsed.blocks);
for (const [i, c] of chunks.entries()) {
  console.log(`\n--- ${i + 1} | pages ${c.pages.map((p) => p.page).join(',') || '-'} | ${c.heading ?? ''}\n${c.content}`);
}
console.log(`\n${parsed.pageCount ?? '-'} pages, ${chunks.length} chunks, ${Math.round(performance.now() - started)} ms`, parsed.warnings);

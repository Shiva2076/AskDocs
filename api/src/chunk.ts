import type { Block } from './parse/types.ts';

export type PageMark = { start: number; page: number };
export type Chunk = {
  heading: string | null;
  content: string;
  /** Where each page's text starts within `content`, so a quote can be traced to its page. */
  pages: PageMark[];
};

const TARGET = 1200;

/** "(blank)" is written out so an empty cell can never be mistaken for a missing one. */
export const tableRow = (cells: string[]) =>
  `| ${cells.map((c) => c.replaceAll('|', '/') || '(blank)').join(' | ')} |`;

function sentences(text: string): string[] {
  const parts = text.split(/(?<=[.!?]["')\]]?)\s+(?=["'(\[]?[A-Z0-9])|\n+/).filter((p) => p.trim());
  // Text with no punctuation still has to be cut somewhere.
  return parts.flatMap((p) => (p.length <= TARGET ? [p] : p.match(/[\s\S]{1,1100}(?:\s|$)|[\s\S]{1,1100}/g) ?? [p]));
}

export function chunkBlocks(blocks: Block[]): Chunk[] {
  const chunks: Chunk[] = [];
  let heading: string | null = null;
  let content = '';
  let pages: PageMark[] = [];
  let lastSentence: { text: string; page: number | null } | null = null;

  const append = (text: string, page: number | null) => {
    if (page !== null && pages.at(-1)?.page !== page) pages.push({ start: content.length, page });
    content += text;
  };
  const flush = (overlap = false) => {
    if (content.trim()) chunks.push({ heading, content: content.trimEnd(), pages });
    content = '';
    pages = [];
    // Repeating one sentence keeps "It may then be extended…" next to what "it" is.
    if (overlap && lastSentence && lastSentence.text.length < 300) append(lastSentence.text, lastSentence.page);
    lastSentence = null;
  };

  for (const block of blocks) {
    if (block.type === 'heading') {
      // Only very short sections share a chunk. A clause packed in with unrelated
      // ones is hard to find: resignation terms were lost behind a list of offences.
      if (content.length > TARGET * 0.15) flush();
      if (!content) heading = block.text;
      append(`${block.text}\n`, block.page);
    } else if (block.type === 'text') {
      for (const sentence of sentences(block.text)) {
        if (content.length + sentence.length > TARGET) flush(true);
        append(`${sentence.trim()} `, block.page);
        lastSentence = { text: `${sentence.trim()} `, page: block.page };
      }
      content = `${content.trimEnd()}\n`;
    } else {
      // Tables stand alone, and every piece repeats the caption and header: a
      // row of numbers without its column names cannot be answered from safely.
      let caption = block.caption;
      if (content.trim().length < 200) {
        // A heading or short line above the table travels with it.
        const above = content.trim().replace(/\n/g, ' ');
        if (!caption || above.includes(caption)) caption = above || caption;
        else caption = [above, caption].filter(Boolean).join(' ');
        content = '';
        pages = [];
        lastSentence = null;
      } else flush();
      const top = [caption, block.header ? tableRow(block.header) : ''].filter(Boolean).join('\n');
      let section = '';
      let empty = true;
      const start = () => {
        const lead = [top, section].filter(Boolean).join('\n');
        append(lead ? `${lead}\n` : '', block.page);
        empty = true;
      };
      start();
      for (const row of block.rows) {
        const text = tableRow(row);
        if (!empty && content.length + text.length > TARGET) { flush(); start(); }
        append(`${text}\n`, block.page);
        empty = false;
        // "Operating expenses" on its own line labels the rows beneath it.
        if (row.length > 1 && row[0] && row.slice(1).every((c) => !c)) section = text;
      }
      flush();
    }
  }
  flush();
  return chunks;
}

/**
 * Rebuilds reading order and tables from positioned text and drawn lines.
 *
 * A PDF has no notion of a table, only strings at coordinates. Plain text
 * extraction flattens "Dental | (blank) | 40" to "Dental 40", and the 40 then
 * looks like it belongs to the wrong column. Everything here exists to keep a
 * value attached to its own row and column, including when its neighbours are
 * empty. Borders and row shading are used when the PDF draws them; otherwise
 * the structure is inferred from alignment.
 */
import type { Block, TableBlock } from './types.ts';

/** y grows downwards and is the text baseline. `size` is the font size. */
export type Item = { text: string; x0: number; x1: number; y: number; size: number };
export type HRule = { y: number; x0: number; x1: number };
export type VRule = { x: number; y0: number; y1: number };
export type Page = { number: number; width: number; height: number; items: Item[]; h?: HRule[]; v?: VRule[] };

type Interval = { x0: number; x1: number };
type Cell = Interval & { text: string };
type Line = { cells: Cell[]; items: Item[]; y: number; size: number };
type Rules = { h: HRule[]; v: VRule[] };

const median = (values: number[]): number => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
};
const overlap = (a: Interval, b: Interval) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
const middle = (line: Line) => line.y - line.size * 0.3;
const lineText = (line: Line) => line.cells.map((c) => c.text).join(' ');

const BULLET = /^([•●○▪■□◦‣⁃–\-*]|\(?([a-z]|[ivx]{1,4}|\d{1,2})[.)])$/i;
/** Only the symbols: "3." and "(a)" can open a real heading. */
const DOT = /^[•●○▪■□◦‣⁃]\s/;

/** Joins text split over two lines, undoing hyphenation but keeping "C-" + "101" as "C-101". */
function joinText(a: string, b: string): string {
  if (!a) return b;
  if (/[a-z]-$/.test(a) && /^[a-z]/.test(b)) return a.slice(0, -1) + b;
  return /\S-$/.test(a) && /^[A-Z0-9]/.test(b) ? a + b : `${a} ${b}`;
}

function toLines(items: Item[], v: VRule[] = []): Line[] {
  const groups: { items: Item[]; y: number; size: number }[] = [];
  for (const item of [...items].sort((a, b) => a.y - b.y || a.x0 - b.x0)) {
    // Looking back a few groups keeps superscripts and slightly offset cells on their line.
    const home = groups.slice(-3).find((g) => Math.abs(g.y - item.y) < 0.45 * Math.min(g.size, item.size));
    if (home) {
      home.items.push(item);
      if (item.size > home.size) home.size = item.size;
    } else groups.push({ items: [item], y: item.y, size: item.size });
  }
  return groups.map((group) => {
    const line: Line = { cells: [], items: group.items, y: group.y, size: group.size };
    const borderBetween = (a: number, b: number) =>
      v.some((r) => r.x > a - 1.5 && r.x < b + 1.5 && r.y0 < middle(line) && r.y1 > middle(line));
    for (const item of group.items.sort((a, b) => a.x0 - b.x0)) {
      const last = line.cells.at(-1);
      const gap = last ? item.x0 - last.x1 : Infinity;
      if (last && gap < group.size && !borderBetween(last.x1, item.x0)) {
        last.text += (gap > 0.12 * group.size ? ' ' : '') + item.text;
        last.x1 = Math.max(last.x1, item.x1);
      } else line.cells.push({ text: item.text, x0: item.x0, x1: item.x1 });
    }
    for (const cell of line.cells) cell.text = cell.text.replace(/\s+/g, ' ').trim();
    line.cells = line.cells.filter((c) => c.text);
    const [first, second] = line.cells;
    // "•    Some text" is a list item, not a two-column table.
    if (line.cells.length === 2 && BULLET.test(first!.text) && !borderBetween(first!.x1, second!.x0)) {
      line.cells = [{ text: `${first!.text} ${second!.text}`, x0: first!.x0, x1: second!.x1 }];
    }
    return line;
  }).filter((line) => line.cells.length);
}

// --- Columns of prose -------------------------------------------------------

/**
 * Finds a run of lines set in two columns of prose and reads the left column
 * before the right. Deliberately strict: reading a real two-column table this
 * way would separate every label from its value, which is worse than leaving
 * prose interleaved. A border drawn across the gap means it is a table.
 */
function splitColumns(lines: Line[], width: number, rules: Rules): Line[][] {
  // Works on raw items: a narrow gap between columns can look like a word space.
  const half = (line: Line, x: number, side: 0 | 1) => {
    const items = line.items.filter((i) => (side ? i.x0 >= x : i.x1 <= x)).sort((a, b) => a.x0 - b.x0);
    if (!items.length) return null;
    const unbroken = items.every((item, i) => !i || item.x0 - items[i - 1]!.x1 < 1.5 * line.size);
    const [x0, x1] = [items[0]!.x0, Math.max(...items.map((i) => i.x1))];
    return { x0, x1, prose: unbroken && x1 - x0 > width * 0.28 };
  };
  let best: { from: number; to: number; x: number; wide: number } | null = null;
  for (let x = width * 0.4; x <= width * 0.6; x += 2) {
    let from = 0;
    for (let i = 0; i <= lines.length; i++) {
      const line = lines[i];
      const ruled = line && i > from && rules.h.some((r) =>
        r.x0 < x - 20 && r.x1 > x + 20 && r.y > middle(lines[i - 1]!) && r.y < middle(line));
      if (line && !ruled) {
        const [l, r] = [half(line, x, 0), half(line, x, 1)];
        const clear = !line.items.some((c) => c.x0 < x && c.x1 > x) && !(l && r && r.x0 - l.x1 < 0.7 * line.size);
        if (clear) continue;
      }
      // Headings and table headers next to the columns can also happen to clear x.
      let [start, end] = [from, i];
      const prose = (l: Line) => half(l, x, 0)?.prose || half(l, x, 1)?.prose;
      while (start < end && !prose(lines[start]!)) start++;
      while (end > start && !prose(lines[end - 1]!)) end--;
      while (end > start && end < i && lines[end]!.y - lines[end - 1]!.y < 1.5 * lines[end]!.size) end++;
      const run = lines.slice(start, end);
      const sides = ([0, 1] as const).map((side) => run.flatMap((l) => half(l, x, side) ?? []));
      const wide = sides.map((parts) => parts.filter((p) => p.prose).length);
      const enough = Math.min(...wide);
      if (enough >= 5 && sides.every((parts, s) => wide[s]! / parts.length > 0.65) && enough > (best?.wide ?? 0)) {
        best = { from: start, to: end, x, wide: enough };
      }
      from = ruled ? i : i + 1;
    }
  }
  if (!best) return [lines];
  const { from, to, x } = best;
  const items = lines.slice(from, to).flatMap((l) => l.items);
  return [
    ...(from ? splitColumns(lines.slice(0, from), width, rules) : []),
    toLines(items.filter((i) => i.x1 <= x), rules.v),
    toLines(items.filter((i) => i.x0 >= x), rules.v),
    ...(to < lines.length ? splitColumns(lines.slice(to), width, rules) : []),
  ];
}

// --- Tables -----------------------------------------------------------------

const isYear = (text: string) => /^(FY\s?)?(19|20)\d\d$/.test(text);
/** A value, as opposed to a label. Years are excluded because they are usually headers. */
export const isValue = (text: string) =>
  !isYear(text) && /^[(\-–—+<>~]*\s*[$€£₹¥]?\s*\(?[\d.,]*\d[\d.,]*\)?\s*(%|[a-zA-Z]{1,3})?\)?\*?$/.test(text);
const isBlankMark = (text: string) => /^[-–—.]+$/.test(text);

/** Columns inferred from where cells line up. */
function alignedColumns(lines: Line[]): Interval[] {
  const most = Math.max(...lines.map((l) => l.cells.length));
  const seeds = lines.filter((l) => l.cells.length === most);
  const spans = (cell: Cell) => seeds.some((s) => s.cells.filter((c) => overlap(c, cell) > 0).length > 1);
  const columns: Interval[] = [];
  const cells = lines
    .filter((l) => l.cells.length > 1 && !l.cells.some(spans))
    .flatMap((l) => l.cells)
    .sort((a, b) => a.x0 - b.x0);
  for (const cell of cells) {
    const last = columns.at(-1);
    if (last && cell.x0 < last.x1) last.x1 = Math.max(last.x1, cell.x1);
    else columns.push({ x0: cell.x0, x1: cell.x1 });
  }
  // If staggered cells ran columns together, trust the fullest row instead.
  return columns.length >= most ? columns : seeds[0]!.cells.map(({ x0, x1 }) => ({ x0, x1 }));
}

/** Places a line's cells in columns. `borders` are the drawn column borders, if there are any. */
function toRow(line: Line, columns: Interval[], borders: VRule[]): string[] {
  const row = columns.map(() => '');
  const put = (i: number, text: string) => { row[i] = row[i] ? `${row[i]} ${text}` : text; };
  const nearest = (cell: Cell) => {
    const centre = (cell.x0 + cell.x1) / 2;
    const distance = (c: Interval) => Math.max(c.x0 - centre, centre - c.x1, 0) * 1000 + Math.abs((c.x0 + c.x1) / 2 - centre);
    return columns.reduce((best, c, i) => (distance(c) < distance(columns[best]!) ? i : best), 0);
  };
  const taken = new Set(line.cells.map(nearest));
  const open = (x: number) => !borders.some((b) => Math.abs(b.x - x) < 2.5 && b.y0 < middle(line) && b.y1 > middle(line));
  for (const cell of line.cells) {
    if (borders.length) {
      // A merged cell reaches across every border that isn't drawn at this height.
      const home = nearest(cell);
      let [from, to] = [home, home];
      while (from > 0 && open(columns[from]!.x0) && !taken.has(from - 1)) from--;
      while (to < columns.length - 1 && open(columns[to]!.x1) && !taken.has(to + 1)) to++;
      // Text centred over several columns heads all of them. Text sitting in one
      // column belongs to that one, even if the border next to it is missing.
      const width = columns[to]!.x1 - columns[from]!.x0;
      const centred = Math.abs((cell.x0 + cell.x1) / 2 - (columns[from]!.x0 + columns[to]!.x1) / 2) < width * 0.12;
      if (line.cells.length === 1 && from === 0) to = from;
      else if (!centred) [from, to] = [home, home];
      for (let i = from; i <= to; i++) put(i, cell.text);
    } else {
      const hits = columns.flatMap((c, i) => (overlap(c, cell) > 0 ? [i] : []));
      for (const i of hits.length ? hits : [nearest(cell)]) put(i, cell.text); // a header can span several columns
    }
  }
  return row;
}

/**
 * Rows without drawn separators. Lines inside one row usually sit closer
 * together than rows do, which also covers cells centred vertically beside
 * wrapped text. Where spacing is even, fall back to judging line by line.
 */
function rowsByAlignment(lines: Line[], columns: Interval[], borders: VRule[]): string[][] {
  const gaps = lines.slice(1).map((l, i) => l.y - lines[i]!.y);
  const sorted = [...gaps].sort((a, b) => a - b);
  let split = 0;
  let jump = 1.25;
  sorted.forEach((gap, i) => {
    const next = sorted[i + 1];
    if (next && gap < 1.35 * lines[0]!.size && next / gap > jump) { jump = next / gap; split = (gap + next) / 2; }
  });
  if (!split) return rowsByLine(lines, columns, borders);
  const groups: Line[][] = [[lines[0]!]];
  gaps.forEach((gap, i) => { if (gap < split) groups.at(-1)!.push(lines[i + 1]!); else groups.push([lines[i + 1]!]); });
  return groups.flatMap((group) => {
    const parts = group.map((line) => toRow(line, columns, borders));
    const complete = parts.filter((p) => p[0] && p.filter(Boolean).length > columns.length / 2);
    return stacksValues(parts) || complete.length > 1 ? rowsByLine(group, columns, borders) : [mergeParts(parts)];
  });
}

/** Two values in one column can't belong to one row. */
const stacksValues = (parts: string[][]) =>
  parts[0]!.some((_, c) => c > 0 && parts.filter((p) => isValue(p[c]!)).length > 1);

const mergeParts = (parts: string[][]) =>
  parts[0]!.map((_, c) => {
    const texts = parts.map((p) => p[c]!).filter(Boolean);
    return texts.filter((t, i) => t !== texts[i - 1]).reduce(joinText, '');
  });

/** Judges each line alone: one that only continues wrapped text joins the row above. */
function rowsByLine(lines: Line[], columns: Interval[], borders: VRule[]): string[][] {
  const gaps = lines.slice(1).map((l, i) => l.y - lines[i]!.y);
  const usualGap = median(gaps);
  const rows: string[][] = [];
  lines.forEach((line, i) => {
    const row = toRow(line, columns, borders);
    const previous = rows.at(-1);
    const filled = row.filter(Boolean);
    const gap = i ? gaps[i - 1]! : Infinity;
    const tight = gap < 1.5 * line.size && gap <= usualGap;
    // A line holding a value is never merged: two values in one cell would be ambiguous.
    const wrapsCells = !row[0] && filled.length < (previous?.filter(Boolean).length ?? 0);
    const wrapsLabel = Boolean(row[0]) && filled.length === 1 && gap < 0.85 * usualGap;
    if (previous && tight && !filled.some(isValue) && (wrapsCells || wrapsLabel)) {
      row.forEach((text, c) => { if (text) previous[c] = joinText(previous[c]!, text); });
    } else rows.push(row);
  });
  return rows;
}

/** Rows with drawn separators: everything between two lines is one row. */
function rowsByBand(bands: Line[][], columns: Interval[], borders: VRule[]): string[][] {
  return bands.flatMap((band) => {
    const parts = band.map((line) => toRow(line, columns, borders));
    // Two values stacked in one column means the PDF only rules off groups of rows.
    return stacksValues(parts) ? rowsByAlignment(band, columns, borders) : [mergeParts(parts)];
  });
}

function toTable(rows: string[][], caption: string, page: number): TableBlock {
  // The header is everything above the first row that holds values.
  const holdsValues = (row: string[]) => {
    const rest = row.slice(1).filter(Boolean);
    return rest.some(isValue) && rest.filter((t) => isValue(t) || isBlankMark(t)).length >= Math.min(rest.length / 2, 1);
  };
  const firstData = rows.findIndex(holdsValues);
  let headerRows = firstData === -1 ? 1 : firstData;
  if (headerRows > 3) headerRows = 1;
  // A first row with its own label in every column is a complete header. What
  // follows is data, even if its value happens to be blank.
  if (headerRows > 1 && new Set(rows[0]!.filter(Boolean)).size === rows[0]!.length) headerRows = 1;
  // "Operating expenses" alone on a line is a section label, not part of the header.
  while (headerRows > 1 && rows[headerRows - 1]!.filter(Boolean).length === 1) headerRows--;
  const header = headerRows
    ? rows[0]!.map((_, c) => [...new Set(rows.slice(0, headerRows).map((r) => r[c]!).filter(Boolean))].join(' '))
    : null;
  return { type: 'table', page, caption, header, rows: rows.slice(headerRows) };
}

/**
 * Many tables have lines only between rows, but draw them cell by cell. The
 * joints between those pieces are the column edges, which matters when two
 * columns sit closer together than a word space.
 */
function addCellEdges(rules: Rules): Rules {
  const lines: { y: number; pieces: HRule[] }[] = [];
  for (const rule of [...rules.h].sort((a, b) => a.y - b.y || a.x0 - b.x0)) {
    if (rule.x1 - rule.x0 < 8) continue;
    const line = lines.findLast((l) => Math.abs(l.y - rule.y) < 1);
    if (line) line.pieces.push(rule); else lines.push({ y: rule.y, pieces: [rule] });
  }
  const joints = lines.map(({ y, pieces }) => {
    const ends = pieces.map((p) => p.x1);
    const xs = pieces.filter((p) => ends.some((x) => Math.abs(x - p.x0) < 0.75)).map((p) => p.x0);
    return { y, xs: [...new Set(xs)], x0: Math.min(...pieces.map((p) => p.x0)), x1: Math.max(...ends) };
  });
  const v = [...rules.v];
  let table: number[] = [];
  const within = (a: number[], b: number[]) => a.every((x) => b.some((o) => Math.abs(o - x) < 0.75));
  joints.forEach((line, i) => {
    const shared = line.xs.filter((x) => joints.filter((j) => j.xs.some((o) => Math.abs(o - x) < 0.75)).length >= 2);
    if (!shared.length) return;
    // Merged cells drop some edges, but edges in new places mean a new table.
    const sameTable = table.length > 0 && (within(shared, table) || within(table, shared));
    table = sameTable && table.length > shared.length ? table : shared;
    const above = joints[i - 1];
    const y0 = sameTable && above && above.x0 < line.x0 + 6 && above.x1 > line.x1 - 6 ? above.y : line.y - 22;
    for (const x of [line.x0, ...shared, line.x1]) v.push({ x, y0, y1: line.y });
  });
  return { h: rules.h, v };
}

type Grid = { from: number; to: number; rows: string[][] };

/** Finds tables whose rows are separated by drawn lines or shading. */
function findGrids(lines: Line[], rules: Rules, isHeading: (l: Line) => boolean, bodySize: number): Grid[] {
  // Borders are often drawn cell by cell, so join the pieces at each height first.
  const full: HRule[] = [];
  for (const rule of [...rules.h].sort((a, b) => a.y - b.y || a.x0 - b.x0)) {
    const touching = full.findLast((r) => Math.abs(r.y - rule.y) < 2 && rule.x0 <= r.x1 + 4 && rule.x1 >= r.x0 - 4);
    if (touching) { touching.x0 = Math.min(touching.x0, rule.x0); touching.x1 = Math.max(touching.x1, rule.x1); } else full.push({ ...rule });
  }
  const clusters: HRule[][] = [];
  for (const rule of full) {
    if (rule.x1 - rule.x0 < 60) continue;
    const home = clusters.find((c) => Math.abs(c[0]!.x0 - rule.x0) < 6 && Math.abs(c[0]!.x1 - rule.x1) < 6);
    if (home) home.push(rule); else clusters.push([rule]);
  }

  const grids: Grid[] = [];
  for (const cluster of clusters) {
    if (cluster.length < 2) continue;
    const { x0, x1 } = cluster[0]!;
    const ys = cluster.map((r) => r.y);
    const [top, bottom] = [ys[0]!, ys.at(-1)!];
    const inside = (l: Line) => l.cells.every((c) => c.x0 > x0 - 8 && c.x1 < x1 + 8);

    const borders = rules.v.filter((b) => b.x > x0 - 4 && b.x < x1 + 4 && b.y1 > top - 3 && b.y0 < bottom + 3);
    const xs: number[] = [];
    for (const x of borders.map((b) => b.x).sort((a, b) => a - b)) if (x - (xs.at(-1) ?? -99) > 4) xs.push(x);

    const close = (piece: { from: number; to: number } | null) => {
      if (!piece) return;
      const own = lines.slice(piece.from, piece.to);
      const bands = new Map<number, Line[]>();
      for (const line of own) {
        const band = ys.filter((y) => y < middle(line)).length;
        bands.set(band, [...(bands.get(band) ?? []), line]);
      }
      const span = own.at(-1)!.y - own[0]!.y;
      // Ignore borders that only exist in part of the table, such as a header's.
      const columnXs = xs.filter((x) =>
        borders.filter((b) => Math.abs(b.x - x) < 4).reduce((sum, b) => sum + Math.max(0, Math.min(b.y1, own.at(-1)!.y) - Math.max(b.y0, own[0]!.y)), 0) >= span * 0.5);
      const boxed = columnXs.length >= 3;
      const multi = [...bands.values()].filter((b) => b.some((l) => l.cells.length > 1)).length;
      // With few lines drawn they may only frame the header and body. Then a
      // full row sitting under another inside one band means rows aren't ruled off.
      const ruledRows = [...bands.values()].slice(1).every((b) => b.slice(1).every((l) => l.cells.length < b[0]!.cells.length));
      if (bands.size < 2 || (!boxed && (multi < bands.size / 2 || (bands.size < 4 && !ruledRows)))) return;
      const columns = boxed
        ? columnXs.slice(1).map((x, i) => ({ x0: columnXs[i]!, x1: x }))
        : alignedColumns(own);
      if (columns.length < 2) return;
      grids.push({ ...piece, rows: rowsByBand([...bands.values()], columns, boxed ? borders : []) });
    };

    let piece: { from: number; to: number } | null = null;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const previous = lines[i - 1];
      const gap = previous ? line.y - previous.y : Infinity;
      const within = middle(line) > top && middle(line) < bottom;
      // Headers often have no border above, and last rows none below.
      const nearTop = middle(line) <= top && (line.cells.length > 1 || piece !== null) && top - line.y < 3 * line.size;
      const nearBottom = middle(line) >= bottom && piece !== null &&
        (line.cells.length > 1 ? line.y - Math.max(bottom, previous!.y) < 2.5 * line.size : gap < 1.4 * line.size && middle(previous!) > bottom);
      const boxedHere = xs.filter((x) => borders.some((b) => Math.abs(b.x - x) < 4 && b.y0 < middle(line) && b.y1 > middle(line))).length >= 2;
      const breaks = line.cells.length === 1 && gap > 1.5 * line.size && (!boxedHere || line.size > bodySize * 1.15) &&
        (isHeading(line) || line.cells[0]!.x1 - line.cells[0]!.x0 > (x1 - x0) * 0.7);
      if (!inside(line) || breaks || !(within || nearTop || nearBottom)) {
        close(piece);
        piece = null;
      } else if (piece) piece.to = i + 1;
      // A table can open mid-row at the top of a page, with one wrapped cell.
      else if (line.cells.length > 1 || (boxedHere && lines[i + 1] && lines[i + 1]!.y - line.y < 1.2 * line.size)) piece = { from: i, to: i + 1 };
    }
    close(piece);
  }
  // Nested or overlapping frames: keep the one that explains the most lines.
  const chosen: Grid[] = [];
  for (const grid of grids.sort((a, b) => b.to - b.from - (a.to - a.from))) {
    if (!chosen.some((c) => grid.from < c.to && c.from < grid.to)) chosen.push(grid);
  }
  return chosen;
}

// --- Blocks -----------------------------------------------------------------

const looksNumbered = (text: string) =>
  text.length < 90 && !/[.;,]$/.test(text) &&
  (/^(section|article|clause|schedule|appendix|annex|part|chapter)\s+([\dIVX]+|[A-Z])\b/i.test(text) || /^\d+(\.\d+)*\.?\s+[A-Z]/.test(text));

function linesToBlocks(lines: Line[], page: number, bodySize: number, rules: Rules): Block[] {
  const isHeading = (line: Line) => {
    const text = lineText(line);
    // Word often draws the dot larger than the words beside it. Taken for a heading,
    // a list item becomes the title of whatever clause follows and search misplaces it.
    if (DOT.test(text)) return false;
    return text.length < 120 && (line.size > bodySize * 1.15 || looksNumbered(text));
  };
  const grids = findGrids(lines, rules, isHeading, bodySize);
  const blocks: Block[] = [];
  let paragraph: Line[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ type: 'text', page, text: paragraph.map(lineText).reduce(joinText) });
    paragraph = [];
  };
  const pushTable = (rows: string[][]) => {
    let caption = paragraph.slice(-2).map(lineText).join(' ');
    const above = blocks.at(-1);
    if (!caption && above && above.type !== 'table' && above.text.length < 160) caption = above.text;
    flush();
    blocks.push(toTable(rows, caption, page));
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const grid = grids.find((g) => g.from === i);
    if (grid) {
      pushTable(grid.rows);
      i = grid.to - 1;
      continue;
    }
    if (line.cells.length > 1) {
      // Grow the table downwards. A lone cell belongs to it only when more columns follow.
      const limit = Math.min(lines.length, ...grids.filter((g) => g.from > i).map((g) => g.from));
      let end = i;
      for (let j = i + 1; j < limit; j++) {
        if (lines[j]!.y - lines[j - 1]!.y > 4 * line.size) break;
        if (lines[j]!.cells.length > 1) end = j;
        else if (j - end > 2 || lineText(lines[j]!).length > 90 || isHeading(lines[j]!)) break;
      }
      // Text that wraps on the very last row has nothing after it to claim it.
      const tail = end + 1 < limit ? lines[end + 1] : undefined;
      if (end > i && tail && tail.cells.length === 1 && tail.cells[0]!.x0 > line.cells[0]!.x1 &&
          tail.y - lines[end]!.y < 1.5 * tail.size) end++;
      const region = lines.slice(i, end + 1);
      if (region.filter((l) => l.cells.length > 1).length >= 2) {
        pushTable(rowsByAlignment(region, alignedColumns(region), []));
        i = end;
        continue;
      }
    }
    if (isHeading(line)) {
      // A long title wraps onto a second line of the same size.
      const last = blocks.at(-1);
      const previous = lines[i - 1];
      if (!paragraph.length && last?.type === 'heading' && previous && Math.abs(previous.size - line.size) < 0.5 &&
          line.size > bodySize * 1.15 && line.y - previous.y < 1.5 * line.size) last.text = joinText(last.text, lineText(line));
      else { flush(); blocks.push({ type: 'heading', page, text: lineText(line) }); }
      continue;
    }
    const previous = paragraph.at(-1);
    const startsItem = BULLET.test(lineText(line).split(' ')[0]!);
    if (previous && (startsItem || line.y - previous.y > 1.65 * Math.max(line.size, previous.size))) flush();
    paragraph.push(line);
  }
  flush();
  return blocks;
}

/**
 * Running headers and footers repeat on most pages. Left in place they pollute
 * every chunk and cut tables in half at page breaks, so each is kept once, up front.
 */
function liftRepeated(pages: Page[]): { pages: Page[]; lifted: Block[] } {
  if (pages.length < 4) return { pages, lifted: [] };
  const signature = (line: Line) => lineText(line).replace(/\d+/g, '#').toLowerCase();
  // Only a short group at the very top or bottom, set apart from the body. Without
  // the gap, the last row of a table ("110") passes for a page number.
  const edges = pages.map((page) => {
    const lines = toLines(page.items);
    const apart = (i: number) => lines[i + 1]!.y - lines[i]!.y > 1.8 * Math.max(lines[i]!.size, lines[i + 1]!.size);
    const found: Line[] = [];
    for (let n = 1; n <= 3 && n < lines.length; n++) {
      if (lines[n - 1]!.y < page.height * 0.12 && apart(n - 1)) { found.push(...lines.slice(0, n)); break; }
    }
    for (let n = 1; n <= 3 && n < lines.length; n++) {
      if (lines.at(-n)!.y > page.height * 0.88 && apart(lines.length - n - 1)) { found.push(...lines.slice(-n)); break; }
    }
    return found;
  });
  const counts = new Map<string, number>();
  for (const lines of edges) {
    for (const s of new Set(lines.map(signature))) counts.set(s, (counts.get(s) ?? 0) + 1);
  }
  const seen = new Set<string>();
  const lifted: Block[] = [];
  const rest = pages.map((page, index) => {
    const drop = edges[index]!.filter((line) => counts.get(signature(line))! >= pages.length * 0.6);
    for (const line of drop) {
      const s = signature(line);
      if (!seen.has(s) && /\p{L}{3}/u.test(s)) lifted.push({ type: 'text', page: page.number, text: lineText(line) });
      seen.add(s);
    }
    if (!drop.length) return page;
    return { ...page, items: page.items.filter((i) => !drop.some((l) => l.items.includes(i))) };
  });
  return { pages: rest, lifted };
}

export function pagesToBlocks(input: Page[]): Block[] {
  const { pages, lifted: blocks } = liftRepeated(input);
  const bodySize = median(pages.flatMap((p) => p.items.map((i) => i.size)));
  let openTable: TableBlock | null = null;
  for (const page of pages) {
    const rules = addCellEdges({ h: page.h ?? [], v: page.v ?? [] });
    const pageBlocks = splitColumns(toLines(page.items, rules.v), page.width, rules)
      .flatMap((lines) => linesToBlocks(lines, page.number, bodySize, rules));
    // Allow for one stray line, such as a page header that wasn't recognised.
    const first = pageBlocks[0]?.type === 'text' && pageBlocks[0].text.length < 80 ? pageBlocks[1] : pageBlocks[0];
    // A table that runs over a page break often has no header on the next page.
    if (openTable?.header && first?.type === 'table' && !first.header && first.rows[0]?.length === openTable.header.length) {
      first.header = openTable.header;
      first.caption = openTable.caption;
      first.continued = true;
    }
    blocks.push(...pageBlocks);
    const last = pageBlocks.at(-1);
    openTable = last?.type === 'table' ? last : null;
  }
  return blocks;
}

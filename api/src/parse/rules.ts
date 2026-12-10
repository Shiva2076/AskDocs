import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { HRule, VRule } from './layout.ts';

type Matrix = number[];
type Operators = { fnArray: number[]; argsArray: unknown[] };

const { OPS } = pdfjs;
// How pdf.js encodes path segments inside constructPath.
const [MOVE, LINE, CURVE, QUADRATIC, CLOSE] = [0, 1, 2, 3, 4];
/** Drawings and maps can hold huge numbers of lines, none of them table borders. */
const MAX_RULES = 5000;
const THIN = 3;

/**
 * Collects straight horizontal and vertical edges drawn on a page: border
 * lines, thin filled rectangles (how many tools draw borders) and the edges of
 * shaded cells.
 */
export function readRules(ops: Operators, viewport: Matrix): { h: HRule[]; v: VRule[] } {
  const h: HRule[] = [];
  const v: VRule[] = [];
  const stack: Matrix[] = [];
  let matrix = viewport;

  const edge = (a: number[], b: number[]) => {
    const [x0, x1] = [Math.min(a[0]!, b[0]!), Math.max(a[0]!, b[0]!)];
    const [y0, y1] = [Math.min(a[1]!, b[1]!), Math.max(a[1]!, b[1]!)];
    if (y1 - y0 < 1 && x1 - x0 > 4) h.push({ y: (y0 + y1) / 2, x0, x1 });
    else if (x1 - x0 < 1 && y1 - y0 > 4) v.push({ x: (x0 + x1) / 2, y0, y1 });
  };
  const shape = (points: number[][], closed: boolean) => {
    if (points.length < 2) return;
    const xs = points.map((p) => p[0]!);
    const ys = points.map((p) => p[1]!);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    // A sliver is one line, not four edges.
    if (y1 - y0 < THIN && x1 - x0 > 4) { h.push({ y: (y0 + y1) / 2, x0, x1 }); return; }
    if (x1 - x0 < THIN && y1 - y0 > 4) { v.push({ x: (x0 + x1) / 2, y0, y1 }); return; }
    points.forEach((p, i) => { if (i) edge(points[i - 1]!, p); });
    if (closed) edge(points.at(-1)!, points[0]!);
  };

  for (let i = 0; i < ops.fnArray.length && h.length + v.length < MAX_RULES; i++) {
    const op = ops.fnArray[i];
    const args = ops.argsArray[i] as unknown[];
    if (op === OPS.save) stack.push(matrix);
    else if (op === OPS.restore) matrix = stack.pop() ?? matrix;
    else if (op === OPS.transform) matrix = pdfjs.Util.transform(matrix, args as Matrix) as Matrix;
    else if (op === OPS.paintFormXObjectBegin) {
      stack.push(matrix);
      if (args[0]) matrix = pdfjs.Util.transform(matrix, args[0] as Matrix) as Matrix;
    } else if (op === OPS.paintFormXObjectEnd) matrix = stack.pop() ?? matrix;
    else if (op === OPS.constructPath) {
      const [paint, [path]] = args as [number, [ArrayLike<number> | null]];
      if (paint === OPS.endPath || !path) continue; // only used for clipping, so nothing is drawn
      const m = matrix;
      const at = (j: number) => {
        const [x, y] = [path[j]!, path[j + 1]!];
        return [m[0]! * x + m[2]! * y + m[4]!, m[1]! * x + m[3]! * y + m[5]!];
      };
      let points: number[][] = [];
      let curved = false;
      const finish = (closed: boolean) => { if (!curved) shape(points, closed); points = []; curved = false; };
      for (let j = 0; j < path.length;) {
        const code = path[j++];
        if (code === MOVE) { finish(false); points.push(at(j)); j += 2; }
        else if (code === LINE) { points.push(at(j)); j += 2; }
        else if (code === CURVE) { curved = true; j += 6; }
        else if (code === QUADRATIC) { curved = true; j += 4; }
        else if (code === CLOSE) finish(true);
        else break; // an encoding we don't know: use what was read so far
      }
      finish(false);
    }
  }
  return { h, v };
}

import { parentPort, workerData } from 'node:worker_threads';
import { UnreadableFile } from './types.ts';

const { data, kind, filename, maxPages } = workerData as {
  data: Uint8Array; kind: string; filename: string; maxPages: number;
};

try {
  const parsed = kind === 'pdf' ? await (await import('./pdf.ts')).parsePdf(data, maxPages)
    : kind === 'docx' ? await (await import('./other.ts')).parseDocx(Buffer.from(data))
    : (await import('./other.ts')).parseText(Buffer.from(data), filename);
  parentPort!.postMessage({ parsed });
} catch (err) {
  parentPort!.postMessage({ error: err instanceof UnreadableFile ? err.message : null, detail: (err as Error).name });
}

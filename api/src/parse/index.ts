import { Worker } from 'node:worker_threads';
import { config } from '../config.ts';
import { UnreadableFile, type Parsed } from './types.ts';

type Message = { parsed?: Parsed; error?: string | null; detail?: string };

/**
 * Uploaded files are untrusted, so parsing happens in a worker with a memory
 * cap and a deadline. A file built to hang or exhaust the parser fails alone.
 */
export function parseFile(file: Buffer, kind: string, filename: string): Promise<Parsed> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), {
      workerData: { data: new Uint8Array(file), kind, filename, maxPages: config.limits.pages },
      resourceLimits: { maxOldGenerationSizeMb: 1024 },
      execArgv: ['--experimental-strip-types', '--no-warnings'], // a no-op on Node 24, needed on 22
      env: {}, // the parser has no business seeing the API key or database passwords
    });
    const fail = (message: string) => finish(() => reject(new UnreadableFile(message)));
    const timer = setTimeout(
      () => fail('This file took too long to read. Try splitting it into smaller files.'),
      config.limits.parseMs);
    function finish(settle: () => void) {
      clearTimeout(timer);
      settle();
      void worker.terminate();
    }
    worker.once('message', (message: Message) => {
      if (message.parsed) return finish(() => resolve(message.parsed!));
      if (!message.error) console.error('parser failed:', message.detail);
      fail(message.error ?? 'This file could not be read.');
    });
    worker.once('error', (err) => {
      console.error('parser crashed:', (err as Error).name);
      fail('This file could not be read. It may be too large or damaged.');
    });
  });
}

export type Me = { email: string; aiReady: boolean; aiHost: string };
export type Doc = {
  id: string;
  name: string;
  activeVersionId: string | null;
  version: number;
  filename: string;
  kind: 'pdf' | 'docx' | 'text';
  status: 'processing' | 'ready' | 'failed';
  progress: number;
  error: string | null;
  warnings: string[];
  pageCount: number | null;
  similarTo: { id: string; name: string } | null;
  hasPrevious: boolean;
};
export type Citation = { documentId: string; chunkId: string; document: string; page: number | null; quote: string };
export type Answer = {
  status: 'answered' | 'not_found';
  claims: { text: string; citations: Citation[] }[];
  missing: string | null;
  mayBeIncomplete: boolean;
  withheld: number;
  closest: Citation[];
};
export type Message =
  | { id: string; role: 'user'; body: { text: string }; outdated: boolean }
  | { id: string; role: 'assistant'; body: Answer | { removed: true }; outdated: boolean };
export type Conversation = { id: string; title: string };
export type Passage = { content: string; heading: string | null; documentId: string; document: string; kind: Doc['kind'] };
export type Stage = { stage: 'searching' | 'reading' | 'checking' | 'waiting'; seconds?: number };

export class ApiError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

const offline = () => new ApiError('offline', 'Could not reach the server. Check your connection and try again.');

async function request(method: string, path: string, init: RequestInit = {}): Promise<Response> {
  const response = await fetch(`/api${path}`, { ...init, method, headers: { 'x-askdocs': '1', ...init.headers } })
    .catch(() => { throw offline(); });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    if (!body?.error) throw offline();
    throw new ApiError(body.error.code, body.error.message);
  }
  return response;
}

export async function api<T = void>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await request(method, path, body === undefined ? {} : {
    body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
  });
  return (response.status === 204 ? undefined : await response.json()) as T;
}

/** Uploads a new document, or a new version of `documentId`. */
export async function upload(file: File, documentId?: string) {
  if (file.size > 25 * 1024 * 1024) throw new ApiError('too_large', 'Files can be up to 25 MB.');
  await request('POST', documentId ? `/documents/${documentId}/versions` : '/documents', {
    body: file,
    headers: { 'content-type': 'application/octet-stream', 'x-filename': encodeURIComponent(file.name) },
  });
}

/** Asks a question, reporting progress until the finished answer has been saved. */
export async function ask(
  input: { conversationId: string | null; question: string; documentIds: string[] | null },
  onStage: (stage: Stage) => void,
): Promise<{ conversationId: string }> {
  const response = await request('POST', '/ask', { body: JSON.stringify(input), headers: { 'content-type': 'application/json' } });
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read().catch(() => { throw offline(); });
    buffer += value ?? '';
    const lines = buffer.split('\n');
    buffer = lines.pop()!;
    for (const line of lines) {
      const event = JSON.parse(line);
      if (event.error) throw new ApiError(event.error.code, event.error.message);
      if (event.done) return event.done;
      onStage(event);
    }
    if (done) throw offline();
  }
}

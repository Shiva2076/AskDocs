import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { ask, getConversation, getPassage } from './answer.ts';
import { blockCrossSite, currentUser, deleteAccount, login, logout, requireUser, signup } from './auth.ts';
import { config } from './config.ts';
import { asUser, pool } from './db.ts';
import * as documents from './documents.ts';
import { AppError, notFound } from './errors.ts';
import { llmReady } from './llm.ts';

export const app = express();
app.disable('x-powered-by');

app.get('/api/health', async (_req, res) => {
  await pool.query('select 1');
  res.json({ ok: true });
});

app.use('/api', blockCrossSite, (_req, res, next) => {
  // Private data: never keep it in a browser or proxy cache.
  res.set({ 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  next();
});

const json = express.json({ limit: '50kb' });
app.post('/api/signup', json, signup);
app.post('/api/login', json, login);
app.post('/api/logout', logout);

// Everything below needs a signed-in user, checked before any body is read.
app.use('/api', requireUser);

const id = (req: Request, name = 'id') => {
  const value = z.uuid().safeParse(req.params[name]);
  if (!value.success) throw notFound();
  return value.data;
};

app.get('/api/me', (_req, res) => {
  res.json({ email: currentUser(res).email, aiReady: llmReady(), aiHost: new URL(config.llm.baseUrl).host });
});
app.delete('/api/me', json, deleteAccount);

const file = express.raw({ type: 'application/octet-stream', limit: config.limits.fileBytes });
function readUpload(req: Request) {
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new AppError(400, 'empty', 'This file is empty.');
  let filename = '';
  try { filename = decodeURIComponent(String(req.headers['x-filename'] ?? '')); } catch { /* handled below */ }
  // eslint-disable-next-line no-control-regex
  filename = filename.replace(/[\u0000-\u001f\u007f/\\]/g, '').trim().slice(-200);
  if (!filename) throw new AppError(400, 'no_name', 'The file needs a name.');
  return { filename, file: req.body };
}

app.get('/api/documents', async (_req, res) => {
  res.json(await documents.listDocuments(currentUser(res).id));
});
app.post('/api/documents', file, async (req, res) => {
  res.status(202).json(await documents.createDocument(currentUser(res).id, readUpload(req)));
});
app.post('/api/documents/:id/versions', file, async (req, res) => {
  res.status(202).json(await documents.addVersion(currentUser(res).id, id(req), readUpload(req)));
});
app.post('/api/documents/:id/restore', async (req, res) => {
  await documents.restorePrevious(currentUser(res).id, id(req));
  res.status(204).end();
});
app.post('/api/documents/:id/merge', async (req, res) => {
  await documents.mergeAsNewVersion(currentUser(res).id, id(req));
  res.status(204).end();
});
app.post('/api/documents/:id/keep-both', async (req, res) => {
  await documents.keepBoth(currentUser(res).id, id(req));
  res.status(204).end();
});
app.delete('/api/documents/:id', async (req, res) => {
  await documents.deleteDocument(currentUser(res).id, id(req));
  res.status(204).end();
});
app.get('/api/documents/:id/file', async (req, res) => {
  const { filename, kind, file: bytes } = await documents.getFile(currentUser(res).id, id(req));
  // Only PDFs open in the browser. Anything else could be dressed up as a web page.
  res.set({
    'content-type': kind === 'pdf' ? 'application/pdf' : 'application/octet-stream',
    'content-disposition': `${kind === 'pdf' ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`,
  });
  res.send(bytes);
});

app.get('/api/passages/:id', async (req, res) => {
  res.json(await getPassage(currentUser(res).id, id(req)));
});

app.get('/api/conversations', async (_req, res) => {
  const user = currentUser(res);
  res.json(await asUser(user.id, async (tx) => (await tx.query(
    `select id, title from conversations where user_id = $1 order by updated_at desc limit 100`, [user.id])).rows));
});
app.get('/api/conversations/:id', async (req, res) => {
  res.json(await getConversation(currentUser(res).id, id(req)));
});
app.delete('/api/conversations/:id', async (req, res) => {
  const user = currentUser(res);
  const conversation = id(req);
  await asUser(user.id, (tx) => tx.query(`delete from conversations where id = $1 and user_id = $2`, [conversation, user.id]));
  res.status(204).end();
});

const Question = z.object({
  conversationId: z.uuid().nullable().default(null),
  question: z.string().trim().min(1, 'Type a question.').max(config.limits.questionChars, `Keep questions under ${config.limits.questionChars} characters.`),
  documentIds: z.array(z.uuid()).min(1).max(config.limits.documentsPerUser).nullable().default(null),
});
const asking = new Set<string>();

/** Replies with one JSON object per line: progress while it works, then the result or an error. */
app.post('/api/ask', json, async (req, res) => {
  const user = currentUser(res);
  const parsed = Question.safeParse(req.body);
  if (!parsed.success) throw new AppError(400, 'invalid', parsed.error.issues[0]!.message);
  if (asking.has(user.id)) throw new AppError(429, 'busy', 'Wait for the current answer to finish.');
  asking.add(user.id);
  res.set({ 'content-type': 'application/x-ndjson', 'x-accel-buffering': 'no' });
  const send = (event: object) => { if (!res.writableEnded) res.write(`${JSON.stringify(event)}\n`); };
  try {
    send({ done: await ask(user.id, parsed.data, (stage, seconds) => send({ stage, seconds })) });
  } catch (err) {
    const { code, message } = toAppError(err);
    send({ error: { code, message } });
  } finally {
    asking.delete(user.id);
    res.end();
  }
});

app.use('/api', () => { throw notFound(); });

function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  const type = (err as { type?: string }).type;
  if (type === 'entity.too.large') {
    return new AppError(413, 'too_large', `Files can be up to ${config.limits.fileBytes / 1024 / 1024} MB.`);
  }
  if (type === 'request.aborted' || type?.startsWith('entity.') || err instanceof z.ZodError) return new AppError(400, 'invalid', 'The request was not valid.');
  // Name and stack only. Database errors carry row contents in other fields.
  console.error((err as Error).stack ?? 'unknown error');
  return new AppError(500, 'internal', 'Something went wrong on our side. Please try again.');
}

app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) return next(err);
  const error = toAppError(err);
  res.status(error.status).json({ error: { code: error.code, message: error.message, ...error.extra } });
});

import { createHash, randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { config } from './config.ts';
import { pool } from './db.ts';
import { AppError } from './errors.ts';

const COOKIE = 'askdocs_session';
const SESSION_DAYS = 14;
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

const derive = (password: string, salt: Buffer, options: ScryptOptions) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(password, salt, 32, options, (err, key) => (err ? reject(err) : resolve(key))));

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString('base64')}:${(await derive(password, salt, SCRYPT)).toString('base64')}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt, key] = stored.split(':').map((part) => Buffer.from(part, 'base64'));
  return timingSafeEqual(await derive(password, salt!, SCRYPT), key!);
}

// Checked when the email is unknown, so response time doesn't reveal who has an account.
const decoy = hashPassword(randomBytes(16).toString('hex'));

const hashToken = (token: string) => createHash('sha256').update(token).digest();

/** Failed sign-ins per email. In memory, which is enough for one API process. */
const failures = new Map<string, { count: number; until: number }>();
const WINDOW_MS = 15 * 60_000;
const MAX_FAILURES = 10;

const Credentials = z.object({
  email: z.string().trim().toLowerCase().max(254).pipe(z.email('Enter a valid email address.')),
  password: z.string().min(10, 'Use at least 10 characters for your password.').max(200),
});

function parseCredentials(body: unknown) {
  const result = Credentials.safeParse(body);
  if (!result.success) throw new AppError(400, 'invalid', result.error.issues[0]!.message);
  return result.data;
}

const cookieOptions = { httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, path: '/' } as const;

async function startSession(res: Response, userId: string) {
  const token = randomBytes(32).toString('base64url');
  // Only a hash is stored: a leaked database cannot be used to sign in.
  await pool.query(
    `insert into sessions (token_hash, user_id, expires_at) values ($1, $2, now() + make_interval(days => $3))`,
    [hashToken(token), userId, SESSION_DAYS]);
  await pool.query(`delete from sessions where expires_at < now()`);
  res.cookie(COOKIE, token, { ...cookieOptions, maxAge: SESSION_DAYS * 86_400_000 });
}

export async function signup(req: Request, res: Response) {
  const { email, password } = parseCredentials(req.body);
  const { rows } = await pool.query(
    `insert into users (email, password_hash) values ($1, $2) on conflict (email) do nothing returning id`,
    [email, await hashPassword(password)]);
  if (!rows[0]) throw new AppError(409, 'email_taken', 'An account with this email already exists. Sign in instead.');
  await startSession(res, rows[0].id);
  res.status(201).json({ email });
}

export async function login(req: Request, res: Response) {
  const { email, password } = parseCredentials(req.body);
  const now = Date.now();
  for (const [key, entry] of failures) if (entry.until < now) failures.delete(key);
  const entry = failures.get(email) ?? { count: 0, until: now + WINDOW_MS };
  if (entry.count >= MAX_FAILURES) {
    throw new AppError(429, 'too_many_attempts', 'Too many failed attempts. Wait 15 minutes and try again.');
  }
  // Counted before the slow check, so parallel guesses can't slip past the limit.
  entry.count++;
  failures.set(email, entry);
  const { rows } = await pool.query(`select id, password_hash from users where email = $1`, [email]);
  const ok = await verifyPassword(password, rows[0]?.password_hash ?? (await decoy));
  if (!rows[0] || !ok) throw new AppError(401, 'bad_credentials', 'Wrong email or password.');
  failures.delete(email);
  await startSession(res, rows[0].id);
  res.json({ email });
}

function readToken(req: Request): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [name, value] = part.trim().split('=');
    if (name === COOKIE) return value;
  }
}

export async function logout(req: Request, res: Response) {
  const token = readToken(req);
  if (token) await pool.query(`delete from sessions where token_hash = $1`, [hashToken(token)]);
  res.clearCookie(COOKIE, cookieOptions);
  res.status(204).end();
}

export async function deleteAccount(req: Request, res: Response) {
  const user = currentUser(res);
  const { password } = z.object({ password: z.string().max(200) }).parse(req.body);
  const { rows } = await pool.query(`select password_hash from users where id = $1`, [user.id]);
  if (!rows[0] || !(await verifyPassword(password, rows[0].password_hash))) {
    throw new AppError(403, 'bad_credentials', 'Wrong password.');
  }
  // Every other table cascades from users.
  await pool.query(`delete from users where id = $1`, [user.id]);
  res.clearCookie(COOKIE, cookieOptions);
  res.status(204).end();
}

export type User = { id: string; email: string };
export const currentUser = (res: Response) => res.locals.user as User;

export async function requireUser(req: Request, res: Response, next: NextFunction) {
  const token = readToken(req);
  const { rows } = token
    ? await pool.query(
        `select u.id, u.email from sessions s join users u on u.id = s.user_id
         where s.token_hash = $1 and s.expires_at > now()`, [hashToken(token)])
    : { rows: [] };
  if (!rows[0]) throw new AppError(401, 'signed_out', 'Please sign in.');
  res.locals.user = rows[0];
  next();
}

/**
 * Browsers only let another site add a custom header after a CORS preflight,
 * and this API never approves one. Together with SameSite cookies this stops
 * cross-site requests from acting as the signed-in user.
 */
export function blockCrossSite(req: Request, _res: Response, next: NextFunction) {
  if (!['GET', 'HEAD'].includes(req.method) && req.headers['x-askdocs'] !== '1') {
    throw new AppError(403, 'cross_site', 'Request blocked.');
  }
  next();
}

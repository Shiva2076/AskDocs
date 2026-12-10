import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { config } from './config.ts';

const base = { host: config.db.host, port: config.db.port, database: config.db.database };

/** Connects as a role that row-level security applies to. Used for everything at runtime. */
export const pool = new pg.Pool({ ...base, user: 'askdocs_app', password: config.db.appPassword, max: 10 });
// An idle connection dropping must not take the process down.
pool.on('error', (err) => console.error('idle database connection failed:', err.message));

export type Tx = pg.PoolClient;

/**
 * The only way to reach user data. Inside `fn`, Postgres itself hides every row
 * that does not belong to `userId`. The setting is local to the transaction, so
 * it cannot leak to the next request that gets the same pooled connection.
 */
export async function asUser<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const tx = await pool.connect();
  let broken = false;
  try {
    await tx.query('begin');
    await tx.query(`select set_config('app.user_id', $1, true)`, [userId]);
    const result = await fn(tx);
    await tx.query('commit');
    return result;
  } catch (err) {
    await tx.query('rollback').catch(() => { broken = true; });
    throw err;
  } finally {
    tx.release(broken);
  }
}

/** Creates the schema and returns uploads that were mid-processing when the API last stopped. */
export async function migrate(): Promise<{ versionId: string; userId: string }[]> {
  const owner = new pg.Client({ ...base, user: 'owner', password: config.db.ownerPassword });
  await owner.connect();
  try {
    await owner.query(`do $$ begin create role askdocs_app login; exception when duplicate_object then null; end $$`);
    await owner.query(`alter role askdocs_app password ${owner.escapeLiteral(config.db.appPassword)}`);
    await owner.query(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'));
    const { rows } = await owner.query(
      `select id as "versionId", user_id as "userId" from versions where status = 'processing' order by created_at`);
    return rows;
  } finally {
    await owner.end();
  }
}

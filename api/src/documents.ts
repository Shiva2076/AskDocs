import { createHash } from 'node:crypto';
import { chunkBlocks } from './chunk.ts';
import { config } from './config.ts';
import { asUser, type Tx } from './db.ts';
import { embed, toVector } from './embed.ts';
import { AppError, notFound } from './errors.ts';
import { parseFile } from './parse/index.ts';
import { UnreadableFile } from './parse/types.ts';
import { fingerprint, looksLikeVersionOf } from './similar.ts';

type Upload = { filename: string; file: Buffer };

function detectKind({ filename, file }: Upload): 'pdf' | 'docx' | 'text' {
  const extension = /\.([a-z0-9]+)$/i.exec(filename)?.[1]?.toLowerCase();
  // Trust the bytes over the name.
  if (file.subarray(0, 1024).includes('%PDF-')) return 'pdf';
  if (extension === 'docx' && file.subarray(0, 2).toString() === 'PK') return 'docx';
  if (extension && ['txt', 'md', 'csv'].includes(extension)) return 'text';
  throw new AppError(415, 'unsupported', 'Only PDF, Word (.docx), text, Markdown and CSV files are supported.');
}

async function insertVersion(tx: Tx, userId: string, documentId: string, number: number, upload: Upload) {
  const { rows } = await tx.query(
    `insert into versions (document_id, user_id, number, filename, kind, size, sha256, file)
     values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
    [documentId, userId, number, upload.filename, detectKind(upload), upload.file.length,
      createHash('sha256').update(upload.file).digest('hex'), upload.file]);
  return rows[0].id as string;
}

async function rejectDuplicate(tx: Tx, userId: string, upload: Upload) {
  const sha = createHash('sha256').update(upload.file).digest('hex');
  const { rows } = await tx.query(
    `select d.name from versions v join documents d on d.id = v.document_id
     where v.user_id = $1 and v.sha256 = $2 and v.status <> 'failed'`, [userId, sha]);
  if (rows[0]) throw new AppError(409, 'duplicate', `You already uploaded this exact file as "${rows[0].name}".`);
}

export async function createDocument(userId: string, upload: Upload) {
  detectKind(upload);
  const result = await asUser(userId, async (tx) => {
    // Serialises one person's uploads so the limit and duplicate checks hold.
    await tx.query(`select pg_advisory_xact_lock(hashtext($1))`, [userId]);
    await rejectDuplicate(tx, userId, upload);
    const { rows: [{ count }] } = await tx.query(`select count(*)::int as count from documents where user_id = $1`, [userId]);
    if (count >= config.limits.documentsPerUser) {
      throw new AppError(409, 'too_many', `You can keep up to ${count} documents. Delete one to add another.`);
    }
    const { rows } = await tx.query(
      `insert into documents (user_id, name) values ($1, $2) returning id`, [userId, upload.filename]);
    return { documentId: rows[0].id as string, versionId: await insertVersion(tx, userId, rows[0].id, 1, upload) };
  });
  enqueue(userId, result.versionId);
  return result;
}

const lockDocument = async (tx: Tx, userId: string, id: string) => {
  const { rows } = await tx.query(
    `select id, name, active_version_id from documents where id = $1 and user_id = $2 for update`, [id, userId]);
  if (!rows[0]) throw notFound();
  return rows[0] as { id: string; name: string; active_version_id: string | null };
};

/**
 * The old version stops being searchable the moment the new one is accepted,
 * not once the new one is ready. For a while the app knows less, but it never
 * answers from a version the user has already told us is out of date.
 */
export async function addVersion(userId: string, documentId: string, upload: Upload) {
  detectKind(upload);
  const versionId = await asUser(userId, async (tx) => {
    await lockDocument(tx, userId, documentId);
    await rejectDuplicate(tx, userId, upload);
    const { rows: [{ next }] } = await tx.query(
      `select max(number) + 1 as next from versions where document_id = $1`, [documentId]);
    await tx.query(`update documents set active_version_id = null, updated_at = now() where id = $1`, [documentId]);
    return insertVersion(tx, userId, documentId, next, upload);
  });
  enqueue(userId, versionId);
  return { documentId, versionId };
}

/** After a replacement fails to process, go back to the version before it. */
export async function restorePrevious(userId: string, documentId: string) {
  await asUser(userId, async (tx) => {
    await lockDocument(tx, userId, documentId);
    const { rows } = await tx.query(
      `select id, status, filename from versions where document_id = $1 order by number desc`, [documentId]);
    const previous = rows.find((v) => v.status === 'ready');
    if (rows[0]?.status !== 'failed' || !previous) throw new AppError(409, 'nothing_to_restore', 'There is no earlier version to go back to.');
    await tx.query(`delete from versions where document_id = $1 and status = 'failed'`, [documentId]);
    await tx.query(`update documents set active_version_id = $2, name = $3, updated_at = now() where id = $1`,
      [documentId, previous.id, previous.filename]);
  });
}

/**
 * Deletes a document and everything taken from it, in one transaction: the
 * original file, its text, its embeddings, and every chat answer the model
 * wrote after reading any part of it, whether or not it was cited.
 */
export async function deleteDocument(userId: string, documentId: string) {
  await asUser(userId, async (tx) => {
    await lockDocument(tx, userId, documentId);
    await tx.query(
      `update messages set body = '{"removed": true}'
       where user_id = $1 and id in (select message_id from message_sources where document_id = $2)`, [userId, documentId]);
    await tx.query(`delete from message_sources where document_id = $1`, [documentId]);
    await tx.query(`delete from documents where id = $1 and user_id = $2`, [documentId, userId]);
  });
}

/** Two separately uploaded documents turn out to be versions of one: fold the new into the old. */
export async function mergeAsNewVersion(userId: string, newId: string) {
  await asUser(userId, async (tx) => {
    const { rows } = await tx.query(`select similar_to from documents where id = $1 and user_id = $2`, [newId, userId]);
    const oldId = rows[0]?.similar_to as string | undefined;
    if (!oldId) throw notFound();
    // Locked in a fixed order so two merges can't deadlock.
    for (const id of [newId, oldId].sort()) await lockDocument(tx, userId, id);
    const { rows: [current] } = await tx.query(
      `select d.name, d.active_version_id as version from documents d where d.id = $1`, [newId]);
    if (!current.version) throw new AppError(409, 'not_ready', 'The new document is not ready yet.');
    await tx.query(`delete from versions where document_id = $1`, [oldId]);
    await tx.query(`update versions set document_id = $1, number = (select coalesce(max(number), 0) + 1 from versions where document_id = $1) where id = $2`,
      [oldId, current.version]);
    await tx.query(`update message_sources set document_id = $1 where document_id = $2`, [oldId, newId]);
    await tx.query(`delete from documents where id = $1`, [newId]);
    await tx.query(`update documents set active_version_id = $2, name = $3, similar_to = null, updated_at = now() where id = $1`,
      [oldId, current.version, current.name]);
  });
}

export async function keepBoth(userId: string, documentId: string) {
  await asUser(userId, (tx) =>
    tx.query(`update documents set similar_to = null where id = $1 and user_id = $2`, [documentId, userId]));
}

export async function listDocuments(userId: string) {
  return asUser(userId, async (tx) => {
    const { rows } = await tx.query(
      `select d.id, d.name, d.active_version_id as "activeVersionId", d.updated_at as "updatedAt",
              v.number as version, v.filename, v.kind, v.size, v.status, v.progress, v.error, v.warnings, v.page_count as "pageCount",
              case when o.id is not null then json_build_object('id', o.id, 'name', o.name) end as "similarTo",
              exists (select 1 from versions p where p.document_id = d.id and p.status = 'ready' and p.number < v.number) as "hasPrevious"
       from documents d
       join lateral (select * from versions where document_id = d.id order by number desc limit 1) v on true
       left join documents o on o.id = d.similar_to
       where d.user_id = $1 order by d.updated_at desc`, [userId]);
    return rows;
  });
}

export async function getFile(userId: string, documentId: string) {
  return asUser(userId, async (tx) => {
    const { rows } = await tx.query(
      `select v.filename, v.kind, v.file from documents d join versions v on v.id = d.active_version_id
       where d.id = $1 and d.user_id = $2`, [documentId, userId]);
    if (!rows[0]) throw notFound();
    return rows[0] as { filename: string; kind: string; file: Buffer };
  });
}

// --- Processing -------------------------------------------------------------

/** Text aimed at an AI rather than a reader. Only used to warn; the defences don't depend on it. */
const INSTRUCTION_LIKE =
  /\b(ignore|disregard|forget|override)\b.{0,30}\b(previous|prior|above|earlier|all|any|system)\b.{0,20}\b(instructions?|prompts?|rules|context)\b|\b(you are|act as) (now )?(an?|the) (ai|assistant|chatbot|language model)\b|\b(ai|assistant|chatbot|language model)s?\b.{0,40}\b(must|should) (say|answer|respond|reply|tell)\b/i;

async function processVersion(userId: string, versionId: string) {
  const row = await asUser(userId, async (tx) => (await tx.query(
    `select document_id, filename, kind, file from versions where id = $1 and user_id = $2 and status = 'processing'`,
    [versionId, userId])).rows[0]);
  if (!row) return; // deleted while it was waiting

  try {
    const parsed = await parseFile(row.file, row.kind, row.filename);
    const chunks = chunkBlocks(parsed.blocks);
    if (!chunks.length) throw new UnreadableFile('No readable text found in this file.');
    const warnings = [...parsed.warnings];
    const suspicious = chunks.find((c) => INSTRUCTION_LIKE.test(c.content));
    if (suspicious) {
      const where = suspicious.pages[0] ? ` (around page ${suspicious.pages[0].page})` : '';
      warnings.push(`Contains text that reads like instructions to an AI${where}. It is treated as ordinary content, but check answers from this document with care.`);
    }
    const name = row.filename.replace(/\.[a-z0-9]+$/i, '');
    let shown = 0;
    const vectors = await embed(
      chunks.map((c) => `${name}${c.heading ? ` - ${c.heading}` : ''}\n${c.content}`), 'passage', async (done) => {
        const percent = Math.floor(done * 100);
        if (percent < shown + 5) return;
        shown = percent;
        const { rowCount } = await asUser(userId, (tx) => tx.query(`update versions set progress = $2 where id = $1`, [versionId, percent]));
        if (!rowCount) throw notFound(); // deleted: no point finishing
      });
    const print = fingerprint(chunks.map((c) => c.content).join('\n'));

    await asUser(userId, async (tx) => {
      const document = await lockDocument(tx, userId, row.document_id);
      const { rows: [latest] } = await tx.query(
        `select id from versions where document_id = $1 order by number desc limit 1`, [document.id]);
      if (latest.id !== versionId) {
        // Something newer arrived while this one was processing.
        await tx.query(`delete from versions where id = $1`, [versionId]);
        return;
      }
      await tx.query(
        `insert into chunks (version_id, user_id, ordinal, heading, content, pages, embedding, tsv)
         select $1, $2, c.ordinal, c.heading, c.content, c.pages, c.embedding::vector,
                to_tsvector('english', coalesce(c.heading, '') || ' ' || c.content)
         from jsonb_to_recordset($3::jsonb) as c(ordinal int, heading text, content text, pages jsonb, embedding text)`,
        [versionId, userId, JSON.stringify(chunks.map((c, ordinal) => ({ ...c, ordinal, embedding: toVector(vectors[ordinal]!) })))]);
      await tx.query(
        `update versions set status = 'ready', page_count = $2, warnings = $3, fingerprint = $4 where id = $1`,
        [versionId, parsed.pageCount, JSON.stringify(warnings), print]);
      // Nothing of the old version is kept once its replacement works.
      const { rowCount: replaced } = await tx.query(
        `delete from versions where document_id = $1 and id <> $2`, [document.id, versionId]);
      const similarTo = replaced ? null : await findSimilar(tx, userId, document.id, { filename: row.filename, fingerprint: print });
      await tx.query(
        `update documents set active_version_id = $2, name = $3, similar_to = $4, updated_at = now() where id = $1`,
        [document.id, versionId, row.filename, similarTo]);
    });
  } catch (err) {
    if (err instanceof AppError && err.code === 'not_found') return; // deleted while processing
    const message = err instanceof UnreadableFile ? err.message : 'Something went wrong while reading this file. Try uploading it again.';
    if (!(err instanceof UnreadableFile)) console.error(`processing ${versionId} failed:`, (err as Error).message);
    await asUser(userId, (tx) =>
      tx.query(`update versions set status = 'failed', error = $2 where id = $1`, [versionId, message]));
  }
}

async function findSimilar(tx: Tx, userId: string, documentId: string, upload: { filename: string; fingerprint: number[] }) {
  const { rows } = await tx.query(
    `select d.id, v.filename, coalesce(v.fingerprint, '{}') as fingerprint
     from documents d join versions v on v.id = d.active_version_id
     where d.user_id = $1 and d.id <> $2 order by d.updated_at desc`, [userId, documentId]);
  return rows.find((other) => looksLikeVersionOf(upload, other))?.id ?? null;
}

// One file at a time: embedding already uses every core. The database row is
// the real queue, so anything waiting here survives a restart (see server.ts).
let tail = Promise.resolve();
export function enqueue(userId: string, versionId: string) {
  tail = tail.then(() => processVersion(userId, versionId)).catch((err) =>
    console.error(`could not record the result for ${versionId}:`, (err as Error).message));
}
/** Resolves when everything queued so far is done. */
export const idle = () => tail;

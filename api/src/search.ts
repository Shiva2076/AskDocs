import type { PageMark } from './chunk.ts';
import type { Tx } from './db.ts';
import { toVector } from './embed.ts';

export type Passage = {
  chunkId: string;
  documentId: string;
  versionId: string;
  document: string;
  heading: string | null;
  content: string;
  pages: PageMark[];
};

const CANDIDATES = 40;
const K = 60; // the usual reciprocal rank fusion constant
/** The best few from each method always make it, however the other one ranks them. */
const GUARANTEED = 3;

/**
 * Meaning and exact words, fused by rank. Vectors find "can I end this early?"
 * in a clause about termination; keywords find "Form W-8BEN" or "Carrier 1234",
 * which vectors blur. The join to active_version_id is what keeps replaced
 * versions out of every answer.
 *
 * Keywords are scored with BM25, written out here because Postgres's own
 * ts_rank ignores how rare a word is. In a 4,000-row contract list that let
 * "termination", found in every chunk, outweigh the one carrier asked about.
 */
export async function search(
  tx: Tx, userId: string, question: string, embedding: number[], documentIds: string[] | null, limit: number,
): Promise<Passage[]> {
  const { rows } = await tx.query(
    `with mine as materialized (
       select c.id, c.version_id, c.heading, c.content, c.pages, c.embedding, c.tsv, d.id as document_id, d.name
       from documents d join chunks c on c.version_id = d.active_version_id
       where d.user_id = $1 and c.user_id = $1 and ($4::uuid[] is null or d.id = any($4))
     ),
     size as (
       select count(*)::float as n, avg(length(content))::float as length from mine
     ),
     words as (
       select unnest(tsvector_to_array(to_tsvector('english', $2))) as word
     ),
     hits as (
       select m.id, t.lexeme, cardinality(t.positions)::float as tf, length(m.content) as length
       from mine m, unnest(m.tsv) t where t.lexeme in (select word from words)
     ),
     rarity as (
       select lexeme, ln(1 + (max(n) - count(*) + 0.5) / (count(*) + 0.5)) as idf from hits, size group by lexeme
     ),
     by_words as (
       select id, row_number() over (order by sum(idf * tf * 2.2 / (tf + 1.2 * (0.6 + 0.4 * hits.length / size.length))) desc, id) as rank
       from hits join rarity using (lexeme), size group by id order by rank limit ${CANDIDATES}
     ),
     by_meaning as (
       select id, row_number() over (order by embedding <=> $3::vector, id) as rank from mine order by rank limit ${CANDIDATES}
     )
     select m.id as "chunkId", m.document_id as "documentId", m.version_id as "versionId",
            m.name as document, m.heading, m.content, m.pages
     from mine m left join by_meaning v on v.id = m.id left join by_words w on w.id = m.id
     where v.id is not null or w.id is not null
     order by least(v.rank, w.rank) <= ${GUARANTEED} desc,
              coalesce(1.0 / (${K} + v.rank), 0) + coalesce(1.0 / (${K} + w.rank), 0) desc, m.id
     limit $5`,
    [userId, question, toVector(embedding), documentIds, limit]);
  return rows;
}

/** Fuses several rankings of the same passages. The top few of each keep their place at the front. */
export function mergeRanked(lists: Passage[][]): Passage[] {
  const found = new Map<string, { passage: Passage; score: number; best: number }>();
  for (const list of lists) {
    list.forEach((passage, i) => {
      const entry = found.get(passage.chunkId) ?? { passage, score: 0, best: Infinity };
      entry.score += 1 / (K + i + 1);
      entry.best = Math.min(entry.best, i + 1);
      found.set(passage.chunkId, entry);
    });
  }
  return [...found.values()]
    .sort((a, b) => Number(b.best <= GUARANTEED) - Number(a.best <= GUARANTEED) || b.score - a.score)
    .map((e) => e.passage);
}

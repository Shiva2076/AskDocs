/**
 * Spots a likely newer version of something already uploaded. Files get renamed
 * ("lease.pdf", "Lease FINAL v2.pdf"), so names alone are not enough.
 */
const HASHES = 96;
const THRESHOLD = 0.4;

function hash(text: string, seed: number): number {
  let h = 2166136261 ^ seed;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  h ^= h >>> 15;
  h = Math.imul(h, 2246822519);
  return (h ^ (h >>> 13)) | 0;
}

/** MinHash of three-word runs: two fingerprints agree in proportion to how much text is shared. */
export function fingerprint(text: string): number[] {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const shingles = new Set<number>();
  for (let i = 0; i + 2 < words.length; i++) shingles.add(hash(`${words[i]} ${words[i + 1]} ${words[i + 2]}`, 0));
  if (shingles.size < 20) return []; // too short to compare meaningfully
  const base = [...shingles];
  return Array.from({ length: HASHES }, (_, seed) => {
    const a = (hash(`a${seed}`, 1) | 1);
    const b = hash(`b${seed}`, 2);
    let min = Infinity;
    for (const s of base) {
      let v = Math.imul(s ^ b, a);
      v = (v ^ (v >>> 16)) | 0;
      if (v < min) min = v;
    }
    return min;
  });
}

export const sharedText = (a: number[], b: number[]) =>
  a.length && a.length === b.length ? a.filter((v, i) => v === b[i]).length / a.length : 0;

/** "Lease_v2 (final) 2024-03.pdf" and "lease.pdf" both become "lease". */
export const plainName = (filename: string) =>
  filename.toLowerCase()
    .replace(/\.[a-z0-9]+$/, '')
    .replace(/[_\-.()[\]]+/g, ' ')
    .replace(/\b(v|ver|version|rev|r)?\s*\d+\b/g, ' ')
    .replace(/\b(final|draft|copy|new|latest|updated|signed|revised|amended|old)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export function looksLikeVersionOf(
  a: { filename: string; fingerprint: number[] },
  b: { filename: string; fingerprint: number[] },
): boolean {
  const name = plainName(a.filename);
  return sharedText(a.fingerprint, b.fingerprint) >= THRESHOLD || (name.length > 2 && name === plainName(b.filename));
}

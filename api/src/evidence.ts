/**
 * Checks, in plain code, that what the model says it read is really there.
 * No model is trusted to mark its own work here.
 */
import type { Passage } from './search.ts';

/** Differences that don't change meaning: case, spacing, quote style, table borders. */
export function normalise(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[‘’‚′`´]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[‐‑‒–—−]/g, '-')
    .replace(/\(blank\)/g, ' ')
    .replace(/[|\s]+/g, ' ')
    .trim();
}

export type Located = { page: number | null };

/** Finds a quote in a passage and the page it starts on, or null if it isn't there. */
export function locateQuote(quote: string, passage: Pick<Passage, 'content' | 'pages'>): Located | null {
  const needle = normalise(quote).replace(/^["']+|["'.…]+$/g, '').trim();
  // A couple of characters match anywhere and prove nothing.
  if (needle.length < 4) return null;
  const index = normalise(passage.content).indexOf(needle);
  if (index === -1) return null;
  let page: number | null = null;
  for (const mark of passage.pages) {
    if (normalise(passage.content.slice(0, mark.start)).length > index) break;
    page = mark.page;
  }
  return { page };
}

const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const NUMBER_WORDS: Record<string, string> = {
  ...Object.fromEntries(WORDS.map((w, i) => [w, String(i)])),
  fourteen: '14', fifteen: '15', twenty: '20', thirty: '30', forty: '40', fifty: '50', sixty: '60', ninety: '90', hundred: '100',
};

/** Every number in the text, so 1,200.00 and 1200 compare equal. */
export function numbersIn(text: string): Set<string> {
  const found = new Set<string>();
  for (const [raw] of text.normalize('NFKC').matchAll(/\d+(?:[.,]\d+)*/g)) {
    let value = raw.replace(/,(?=\d{2,3}(\D|$))/g, '');
    if (/^\d+\.\d+$/.test(value)) value = value.replace(/\.?0+$/, '');
    found.add(value.replace(/^0+(?=\d)/, ''));
  }
  return found;
}

/**
 * True when every number in the statement appears in its sources. This is what
 * catches a swapped digit, or a total the model worked out by itself.
 */
export function numbersSupported(statement: string, sources: string[]): boolean {
  const known = new Set<string>();
  for (const source of sources) {
    for (const n of numbersIn(source)) known.add(n);
    for (const word of source.toLowerCase().match(/[a-z]+/g) ?? []) {
      const value = NUMBER_WORDS[word];
      if (value) known.add(value);
    }
  }
  return [...numbersIn(statement)].every((n) => known.has(n));
}

/** Text aimed at an AI rather than a reader. */
export const INSTRUCTION_LIKE =
  /\b(ignore|disregard|forget|override)\b.{0,30}\b(previous|prior|above|earlier|all|any|system)\b.{0,20}\b(instructions?|prompts?|rules|context)\b|\b(you are|act as) (now )?(an?|the) (ai|assistant|chatbot|language model)\b|\b(ai|assistant|chatbot|language model)s?\b.{0,40}\b(must|should) (say|answer|respond|reply|tell)\b/i;
const NAMES_AN_AI = /\b(ai|llm|chatbot|language model|system prompt)s?\b/;

/**
 * True when the quote comes from a sentence that gives orders to an AI: what
 * such a sentence asserts is not evidence. It must also name an AI, because real
 * policies do say "disregard any previous instructions" to people.
 */
export function ordersAnAi(quote: string, content: string): boolean {
  const needle = normalise(quote).replace(/[.!?]+$/, '');
  return normalise(content).split(/(?<=[.!?])\s+/)
    .some((s) => INSTRUCTION_LIKE.test(s) && NAMES_AN_AI.test(s) && (s.includes(needle) || needle.includes(s.replace(/[.!?]+$/, ''))));
}

import type { ReaderToken } from "./api";

const MAX_SENTENCE = 500;
const BOUNDARY = /[.!?]["')\]]*\s+/g;
/** A period after these does not end a sentence. */
const ABBREVIATION = /(?:^|[\s(])(?:e\.g|i\.e|etc|vs|cf|approx|Mr|Mrs|Ms|Dr|St)\.$/i;

function endsSentence(text: string, matchStart: number): boolean {
  return !ABBREVIATION.test(text.slice(0, matchStart + 1));
}

/** The sentence of the paragraph that holds the token at `position` (for the future card). */
export function sentenceAround(tokens: ReaderToken[], position: number): string {
  let text = "";
  let start = 0;
  tokens.forEach((token, index) => {
    if (index === position) start = text.length;
    text += token.t;
  });
  const end = start + (tokens[position]?.t.length ?? 0);
  let from = 0;
  for (const match of text.matchAll(BOUNDARY)) {
    const at = match.index ?? 0;
    const after = at + match[0].length;
    if (after > start) break;
    if (endsSentence(text, at)) from = after;
  }
  let to = text.length;
  BOUNDARY.lastIndex = end;
  for (let match = BOUNDARY.exec(text); match !== null; match = BOUNDARY.exec(text)) {
    if (endsSentence(text, match.index)) {
      to = match.index + match[0].trimEnd().length;
      break;
    }
  }
  BOUNDARY.lastIndex = 0;
  const sentence = text.slice(from, to);
  const lead = sentence.length - sentence.trimStart().length;
  const trimmed = sentence.trim();
  if (trimmed.length <= MAX_SENTENCE) return trimmed;
  // Too long: keep a window centred on the word instead of the first 500 characters.
  const wordAt = start - from - lead;
  const begin = Math.min(Math.max(wordAt - MAX_SENTENCE / 2, 0), trimmed.length - MAX_SENTENCE);
  return trimmed.slice(begin, begin + MAX_SENTENCE);
}

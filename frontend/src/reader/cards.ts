import type { BankWord } from "./api";

export type Rating = 1 | 2 | 3 | 4;

export const RATINGS: { rating: Rating; name: string }[] = [
  { rating: 1, name: "Не вспомнил" },
  { rating: 2, name: "С трудом" },
  { rating: 3, name: "Вспомнил" },
  { rating: 4, name: "Легко" },
];

/** The wait the server's `schedule()` would give for the rating (DR17). The client has no SM-2 of its own. */
export function intervalHint(word: BankWord, rating: Rating): string {
  const wait = word.next_intervals[rating];
  return "days" in wait ? `${wait.days} дн` : wait.minutes <= 1 ? "<1 мин" : `${wait.minutes} мин`;
}

export function plural(count: number, forms: [string, string, string]): string {
  const tens = count % 100;
  const last = count % 10;
  if (tens >= 11 && tens <= 14) return forms[2];
  if (last === 1) return forms[0];
  if (last >= 2 && last <= 4) return forms[1];
  return forms[2];
}

export const wordsCount = (count: number): string =>
  `${count} ${plural(count, ["слово", "слова", "слов"])}`;

function escapePattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The lemma first, then its regular forms (s, es, d, ed, ing; e dropped, y to i, a doubled consonant). */
function forms(lemma: string): string[] {
  const last = lemma.slice(-1);
  const stem = lemma.slice(0, -1);
  const list = [lemma, lemma + "s", lemma + "es", lemma + "d", lemma + "ed", lemma + "ing"];
  if (last === "e") list.push(stem + "ing");
  if (last === "y") list.push(stem + "ies", stem + "ied");
  list.push(lemma + last + "ed", lemma + last + "ing");
  return list;
}

/**
 * Splits the sentence around the form of the word it was saved from. The bank stores the lemma,
 * the sentence holds an inflected form: only whole words from `forms()` count, so "use" does not
 * mark "user" and "be" does not mark "before". No match (irregular forms): no marker.
 */
export function splitSentence(sentence: string, lemma: string): [string, string, string] | null {
  for (const form of forms(lemma)) {
    const match = new RegExp(
      `(^|[^\\p{L}\\p{N}_])(${escapePattern(form)})(?![\\p{L}\\p{N}_])`,
      "iu",
    ).exec(sentence);
    if (match === null) continue;
    const start = match.index + (match[1]?.length ?? 0);
    const found = match[2] ?? "";
    return [sentence.slice(0, start), found, sentence.slice(start + found.length)];
  }
  return null;
}

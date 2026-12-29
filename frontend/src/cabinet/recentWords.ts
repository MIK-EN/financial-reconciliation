import type { BankWord } from "../reader/api";

/** The latest saved first: the server sends words in review order. */
export function recentWords(words: BankWord[], count: number): BankWord[] {
  return [...words].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, count);
}

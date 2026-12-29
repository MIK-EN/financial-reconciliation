import type { BankWord } from "../reader/api";

function dueLabel(dueAt: string): string {
  const days = Math.ceil((new Date(dueAt).getTime() - Date.now()) / 86_400_000);
  if (days <= 0) return "повторить сегодня";
  return days === 1 ? "повтор завтра" : `повтор через ${days} дн`;
}

/** `articleGone`: the article the word was met in was deleted on this page. */
export function wordMeta(word: BankWord, articleGone: boolean): string {
  return `${articleGone ? "Статья удалена" : (word.document_title ?? "Статья удалена")} · ${dueLabel(word.due_at)}`;
}

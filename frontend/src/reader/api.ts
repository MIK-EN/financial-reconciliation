import { ApiRequestError } from "../api";
import { parseApiError } from "../types";

export interface ReaderToken {
  t: string;
  lemma: string | null;
  kind?: "code";
}

export interface Extracted {
  title: string;
  source_url: string | null;
  /** The tokenized text itself: the article is saved with it, not glued back from tokens. */
  text: string;
  text_sha256: string;
  truncated: boolean;
  paragraphs: ReaderToken[][];
  /** Set for an article opened from the bank: it is already saved, `text` is then empty. */
  documentId?: string;
  /** The server's reading position of a saved article (DR5). */
  startParagraph?: number;
}

export type ExtractInput =
  | { kind: "paste"; text: string }
  | { kind: "url"; url: string };

function parseToken(value: unknown): ReaderToken {
  if (value === null || typeof value !== "object") throw new Error("Invalid reader response");
  const data = value as Record<string, unknown>;
  if (typeof data.t !== "string") throw new Error("Invalid reader response");
  const lemma = typeof data.lemma === "string" ? data.lemma : null;
  return data.kind === "code" ? { t: data.t, lemma, kind: "code" } : { t: data.t, lemma };
}

export function parseExtracted(value: unknown): Extracted {
  if (value === null || typeof value !== "object") throw new Error("Invalid reader response");
  const data = value as Record<string, unknown>;
  if (
    typeof data.title !== "string" ||
    typeof data.text !== "string" ||
    typeof data.text_sha256 !== "string" ||
    typeof data.truncated !== "boolean" ||
    !Array.isArray(data.paragraphs)
  ) {
    throw new Error("Invalid reader response");
  }
  return {
    title: data.title,
    source_url: typeof data.source_url === "string" ? data.source_url : null,
    text: data.text,
    text_sha256: data.text_sha256,
    truncated: data.truncated,
    paragraphs: data.paragraphs.map((paragraph) => {
      if (!Array.isArray(paragraph)) throw new Error("Invalid reader response");
      return paragraph.map(parseToken);
    }),
  };
}

async function readBody(response: Response, tolerateBroken: boolean): Promise<unknown> {
  try {
    return await response.json();
  } catch (caught) {
    // A cancelled read must stay an abort; a broken error body is just "no body".
    if (isAbort(caught) || !tolerateBroken) throw caught;
    return null;
  }
}

/** Pasted or read from a file. Guests may import: the endpoint needs no session. */
export async function extractText(
  input: Extract<ExtractInput, { kind: "paste" }>,
  signal?: AbortSignal,
): Promise<Extracted> {
  const response = await fetch("/api/v1/reader/extract", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) {
    throw new ApiRequestError(response.status, parseApiError(await readBody(response, true)));
  }
  return parseExtracted(await readBody(response, false));
}

const IMPORT_ERRORS: Record<string, string> = {
  empty_url: "Вставьте ссылку.",
  empty_text: "Вставьте текст.",
  invalid_url: "Это не похоже на ссылку. Нужен адрес вида https://example.com/docs.",
  too_many_redirects: "Страница слишком много раз перенаправляет на другие адреса.",
  not_html: "По этой ссылке не веб-страница, а другой тип файла.",
  too_large: "Страница слишком большая, чтобы её открыть.",
  no_text: "На странице не нашли текст для чтения.",
  fetch_failed: "Не удалось открыть страницу.",
  fetch_timeout: "Страница отвечает слишком долго.",
  import_busy: "Сейчас много импортов. Попробуйте через минуту или вставьте текст.",
  import_unavailable: "Импорт по ссылке временно недоступен. Вставьте текст.",
  import_failed: "Не удалось открыть страницу. Попробуйте ещё раз или вставьте текст.",
  import_not_found: "Импорт потерялся. Попробуйте ещё раз.",
  import_timeout: "Страница открывается слишком долго. Попробуйте позже или вставьте текст.",
  request_too_large: "Текст слишком большой: больше 256 КБ. Вставьте его часть.",
};

export function importErrorMessage(error: unknown): string {
  if (error instanceof ApiRequestError) {
    const known = error.body === null ? undefined : IMPORT_ERRORS[error.body.code];
    if (known !== undefined) return known;
    if (error.status === 429) return "Слишком много запросов. Подождите минуту.";
    if (error.status === 413) return IMPORT_ERRORS.request_too_large ?? "";
    if (error.status >= 500) {
      return "Сервис временно недоступен. Попробуйте ещё раз или вставьте текст.";
    }
    return "Не удалось открыть текст. Попробуйте ещё раз.";
  }
  if (error instanceof TypeError) {
    return "Не удалось связаться с сервером. Проверьте соединение.";
  }
  return "Не удалось открыть текст. Попробуйте ещё раз.";
}

export function isTooLarge(error: unknown): boolean {
  return error instanceof ApiRequestError && error.status === 413;
}

async function bankRequest<T>(
  path: string,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  csrfToken: string | null,
  body?: unknown,
  signal?: AbortSignal,
  keepalive = false,
): Promise<T> {
  const response = await fetch(`/api/v1/reader/${path}`, {
    method,
    credentials: "same-origin",
    // The browser adds Origin itself; the CSRF token is the signed-in session's.
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(csrfToken === null ? {} : { "X-CSRF-Token": csrfToken }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    ...(signal === undefined ? {} : { signal }),
    ...(keepalive ? { keepalive } : {}),
  });
  if (!response.ok) {
    throw new ApiRequestError(response.status, parseApiError(await readBody(response, true)));
  }
  if (response.status === 204) return undefined as T;
  return (await readBody(response, false)) as T;
}

/** Upsert by the text hash: saving the same article twice returns the same id. */
export async function saveDocument(csrfToken: string, article: Extracted): Promise<string> {
  const saved = await bankRequest<{ id?: unknown }>("documents", "POST", csrfToken, {
    title: article.title,
    text: article.text,
    source_url: article.source_url,
  });
  if (typeof saved?.id !== "string") throw new Error("Invalid reader response");
  return saved.id;
}

/** The word and its occurrence are written together; saving a known word edits its translation. */
export async function saveWord(
  csrfToken: string,
  lemma: string,
  word: { translation: string; document_id: string; sentence: string },
): Promise<void> {
  await bankRequest<unknown>("words/" + encodeURIComponent(lemma), "PUT", csrfToken, word);
}

export async function fetchSavedLemmas(signal: AbortSignal): Promise<string[]> {
  const data = await bankRequest<{ lemmas?: unknown }>("lemmas", "GET", null, undefined, signal);
  if (!Array.isArray(data?.lemmas) || data.lemmas.some((lemma) => typeof lemma !== "string")) {
    throw new Error("Invalid reader response");
  }
  return data.lemmas as string[];
}

/** A saved word as GET /words returns it; the sentence and article come from its latest occurrence. */
export interface BankWord {
  id: string;
  lemma: string;
  translation: string;
  interval_days: number;
  repetitions: number;
  review_count: number;
  due_at: string;
  created_at: string;
  /** What each rating would schedule, from the server's `schedule()`. */
  next_intervals: Record<1 | 2 | 3 | 4, { days: number } | { minutes: number }>;
  sentence: string | null;
  document_id: string | null;
  document_title: string | null;
}

function parseInterval(value: unknown): { days: number } | { minutes: number } {
  const data = (value ?? {}) as Record<string, unknown>;
  if (typeof data.days === "number") return { days: data.days };
  if (typeof data.minutes === "number") return { minutes: data.minutes };
  throw new Error("Invalid reader response");
}

function parseWord(value: unknown): BankWord {
  if (value === null || typeof value !== "object") throw new Error("Invalid reader response");
  const data = value as Record<string, unknown>;
  const intervals = (data.next_intervals ?? {}) as Record<string, unknown>;
  if (
    typeof data.id !== "string" ||
    typeof data.lemma !== "string" ||
    typeof data.translation !== "string" ||
    typeof data.interval_days !== "number" ||
    typeof data.repetitions !== "number" ||
    typeof data.review_count !== "number" ||
    typeof data.due_at !== "string"
  ) {
    throw new Error("Invalid reader response");
  }
  return {
    id: data.id,
    lemma: data.lemma,
    translation: data.translation,
    interval_days: data.interval_days,
    repetitions: data.repetitions,
    review_count: data.review_count,
    due_at: data.due_at,
    // Missing only from a server rolled back under an open page: the word then sorts last.
    created_at: typeof data.created_at === "string" ? data.created_at : "",
    next_intervals: {
      1: parseInterval(intervals["1"]),
      2: parseInterval(intervals["2"]),
      3: parseInterval(intervals["3"]),
      4: parseInterval(intervals["4"]),
    },
    sentence: typeof data.sentence === "string" && data.sentence !== "" ? data.sentence : null,
    document_id: typeof data.document_id === "string" ? data.document_id : null,
    document_title: typeof data.document_title === "string" ? data.document_title : null,
  };
}

/** Words of the signed-in user: `due` keeps only those due now; `documentId` only those met in that article. */
export async function fetchWords(
  filter: { due?: boolean; documentId?: string | null },
  signal: AbortSignal,
): Promise<BankWord[]> {
  const query = new URLSearchParams();
  if (filter.due === true) query.set("due", "today");
  if (filter.documentId != null) query.set("document_id", filter.documentId);
  const text = query.toString();
  const data = await bankRequest<unknown>(
    "words" + (text === "" ? "" : "?" + text),
    "GET",
    null,
    undefined,
    signal,
  );
  if (!Array.isArray(data)) throw new Error("Invalid reader response");
  return data.map(parseWord);
}

/** A saved article as GET /documents lists it (the text itself stays on the server). */
export interface DocumentItem {
  id: string;
  title: string;
  source_url: string | null;
  word_count: number;
  last_paragraph: number;
  created_at: string;
  text_sha256: string | null;
}

function parseDocumentItem(value: unknown): DocumentItem {
  if (value === null || typeof value !== "object") throw new Error("Invalid reader response");
  const data = value as Record<string, unknown>;
  if (
    typeof data.id !== "string" ||
    typeof data.title !== "string" ||
    typeof data.word_count !== "number" ||
    typeof data.last_paragraph !== "number" ||
    typeof data.created_at !== "string"
  ) {
    throw new Error("Invalid reader response");
  }
  return {
    id: data.id,
    title: data.title,
    source_url: typeof data.source_url === "string" ? data.source_url : null,
    word_count: data.word_count,
    last_paragraph: data.last_paragraph,
    created_at: data.created_at,
    text_sha256: typeof data.text_sha256 === "string" ? data.text_sha256 : null,
  };
}

/** The user's articles, newest first. */
export async function fetchDocuments(signal: AbortSignal): Promise<DocumentItem[]> {
  const data = await bankRequest<unknown>("documents", "GET", null, undefined, signal);
  if (!Array.isArray(data)) throw new Error("Invalid reader response");
  return data.map(parseDocumentItem);
}

/** A saved article ready for the reader: its tokens and the server's reading position. */
export async function fetchDocument(id: string, signal: AbortSignal): Promise<Extracted> {
  const data = await bankRequest<unknown>(`documents/${encodeURIComponent(id)}`, "GET", null, undefined, signal);
  const item = parseDocumentItem(data);
  const paragraphs = (data as { paragraphs?: unknown }).paragraphs;
  if (!Array.isArray(paragraphs)) throw new Error("Invalid reader response");
  const parsed = parseExtracted({
    title: item.title,
    source_url: item.source_url,
    text: "",
    text_sha256: (data as { text_sha256?: unknown }).text_sha256,
    truncated: false,
    paragraphs,
  });
  return { ...parsed, documentId: item.id, startParagraph: item.last_paragraph };
}

export async function deleteDocument(csrfToken: string, id: string): Promise<void> {
  await bankRequest<void>(`documents/${encodeURIComponent(id)}`, "DELETE", csrfToken);
}

/** Fire-and-forget by design: a lost position is a convenience lost, never an error. */
export async function saveReadingPosition(csrfToken: string, id: string, paragraph: number): Promise<void> {
  await bankRequest<unknown>(
    `documents/${encodeURIComponent(id)}`,
    "PATCH",
    csrfToken,
    { last_paragraph: paragraph },
    undefined,
    true,
  );
}

export async function updateTranslation(csrfToken: string, wordId: string, translation: string): Promise<BankWord> {
  return parseWord(
    await bankRequest<unknown>(`words/${encodeURIComponent(wordId)}`, "PATCH", csrfToken, { translation }),
  );
}

export async function deleteWord(csrfToken: string, wordId: string): Promise<void> {
  await bankRequest<void>(`words/${encodeURIComponent(wordId)}`, "DELETE", csrfToken);
}

/** The saved copy of an article (found by the text hash) with its server position, or null if it was never saved. */
export async function findDocument(sha: string, signal: AbortSignal): Promise<DocumentItem | null> {
  const found = (await fetchDocuments(signal)).find((item) => item.text_sha256 === sha);
  return found ?? null;
}

/** The id of the saved copy of an article (found by the text hash), or null if it was never saved. */
export async function fetchDocumentId(sha: string, signal: AbortSignal): Promise<string | null> {
  const data = await bankRequest<unknown>("documents", "GET", null, undefined, signal);
  if (!Array.isArray(data)) return null;
  for (const item of data) {
    const entry = item as { id?: unknown; text_sha256?: unknown } | null;
    if (entry?.text_sha256 === sha && typeof entry.id === "string") return entry.id;
  }
  return null;
}

/** `expectedReviewCount` guards against a double rating: a stale one is a 409 (see isStaleReview). */
export async function reviewWord(
  csrfToken: string,
  wordId: string,
  rating: 1 | 2 | 3 | 4,
  expectedReviewCount: number,
): Promise<BankWord> {
  const saved = await bankRequest<unknown>(`words/${encodeURIComponent(wordId)}/review`, "POST", csrfToken, {
    rating,
    expected_review_count: expectedReviewCount,
  });
  return parseWord(saved);
}

export function isStaleReview(error: unknown): boolean {
  return error instanceof ApiRequestError && error.status === 409;
}

export function isDocumentLimit(error: unknown): boolean {
  return error instanceof ApiRequestError && error.status === 409 && error.body?.code === "document_limit";
}

export function isUnauthorized(error: unknown): boolean {
  return error instanceof ApiRequestError && error.status === 401;
}

export function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

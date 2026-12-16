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

/** Guests may import: the endpoint needs no session. `signal` cancels a slow page fetch. */
export async function extractText(input: ExtractInput, signal?: AbortSignal): Promise<Extracted> {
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
  method: "GET" | "POST" | "PUT",
  csrfToken: string | null,
  body?: unknown,
  signal?: AbortSignal,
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
  });
  if (!response.ok) {
    throw new ApiRequestError(response.status, parseApiError(await readBody(response, true)));
  }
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

export function isDocumentLimit(error: unknown): boolean {
  return error instanceof ApiRequestError && error.status === 409 && error.body?.code === "document_limit";
}

export function isUnauthorized(error: unknown): boolean {
  return error instanceof ApiRequestError && error.status === 401;
}

export function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

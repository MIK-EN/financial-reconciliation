export interface Meaning {
  translation: string;
  source: "glossary" | "wiktionary";
}

/** Answers per lemma for the life of the page: a word is looked up once per session. */
const cache = new Map<string, Meaning[]>();

export function cachedMeanings(lemma: string): Meaning[] | undefined {
  return cache.get(lemma);
}

function parseMeanings(value: unknown): Meaning[] {
  const list = (value as { meanings?: unknown } | null)?.meanings;
  if (!Array.isArray(list)) throw new Error("Invalid dictionary response");
  return list.map((item: unknown) => {
    const data = item as Record<string, unknown> | null;
    if (
      typeof data?.translation !== "string" ||
      (data.source !== "glossary" && data.source !== "wiktionary")
    ) {
      throw new Error("Invalid dictionary response");
    }
    return { translation: data.translation, source: data.source };
  });
}

/** Up to three meanings, curated glossary first (the backend orders them). */
export async function fetchMeanings(lemma: string, signal: AbortSignal): Promise<Meaning[]> {
  const known = cache.get(lemma);
  if (known !== undefined) return known;
  const response = await fetch(`/api/v1/reader/dictionary/${encodeURIComponent(lemma)}`, {
    credentials: "same-origin",
    signal,
  });
  // 422: the backend cannot look this spelling up; retrying would never help.
  const meanings = response.status === 422 ? [] : await readMeanings(response);
  const shown = meanings.slice(0, 3);
  cache.set(lemma, shown);
  return shown;
}

async function readMeanings(response: Response): Promise<Meaning[]> {
  if (!response.ok) throw new Error(`Dictionary request failed: ${response.status}`);
  // A cancelled body read must stay an abort.
  return parseMeanings(await response.json());
}

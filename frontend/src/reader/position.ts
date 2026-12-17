import { useCallback, useEffect, useRef } from "react";

import { saveReadingPosition, type Extracted } from "./api";

const PREFIX = "reader:position:";

/** Guest reading position: the paragraph index, keyed by the text hash. */
export function loadPosition(sha: string, paragraphs: number): number {
  try {
    const value = Number(window.localStorage.getItem(PREFIX + sha));
    return Number.isInteger(value) && value >= 0 && value < paragraphs ? value : 0;
  } catch {
    return 0;
  }
}

export function savePosition(sha: string, paragraph: number): void {
  try {
    window.localStorage.setItem(PREFIX + sha, String(paragraph));
  } catch {
    // Storage may be disabled or full; the position is a convenience only.
  }
}

/** Where reading starts: a saved article keeps its position on the server (DR5), the rest in this browser. */
export function startParagraph(article: Extracted): number {
  if (article.documentId === undefined) return loadPosition(article.text_sha256, article.paragraphs.length);
  const start = article.startParagraph ?? 0;
  return Number.isInteger(start) && start >= 0 && start < article.paragraphs.length ? start : 0;
}

const SERVER_DELAY_MS = 600;

/**
 * The signed-in reader's position goes to the server after the scrolling pauses and when the
 * article is left or the page is hidden. A failure is silent: the position is a convenience.
 * A position seen before the article's id is known waits and is sent the moment the id appears;
 * one request at a time, so an older value never overwrites a newer one.
 */
export function useServerPosition(csrfToken: string | null, documentId: string | null): (paragraph: number) => void {
  const target = useRef<{ csrf: string; id: string } | null>(null);
  const pending = useRef<number | null>(null);
  const sending = useRef(false);
  const timer = useRef(0);

  const flush = useCallback(() => {
    window.clearTimeout(timer.current);
    const paragraph = pending.current;
    const where = target.current;
    // Without a target the position stays: it is sent once the article is known.
    if (paragraph === null || where === null || sending.current) return;
    pending.current = null;
    sending.current = true;
    saveReadingPosition(where.csrf, where.id, paragraph)
      .catch(() => undefined)
      .finally(() => {
        sending.current = false;
        if (pending.current !== null) flush();
      });
  }, []);

  useEffect(() => {
    target.current = csrfToken !== null && documentId !== null ? { csrf: csrfToken, id: documentId } : null;
    flush();
    // The cleanup runs with the old target: a position waiting for it is sent there, not lost.
    return flush;
  }, [csrfToken, documentId, flush]);

  useEffect(() => {
    const onHidden = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onHidden);
    };
  }, [flush]);

  return useCallback(
    (paragraph: number) => {
      pending.current = paragraph;
      window.clearTimeout(timer.current);
      if (target.current !== null) timer.current = window.setTimeout(flush, SERVER_DELAY_MS);
    },
    [flush],
  );
}

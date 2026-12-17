import { useEffect, useRef, useState } from "react";

import {
  fetchSavedLemmas,
  isDocumentLimit,
  isUnauthorized,
  saveDocument,
  saveWord,
  type Extracted,
} from "./api";

export type SaveStatus = "idle" | "saving" | "saved" | "error" | "limit";

export interface WordToSave {
  lemma: string;
  translation: string;
  sentence: string;
}

export interface BankLink {
  /** The signed-in session's CSRF token; null for a guest. */
  csrfToken: string | null;
  signInOpen: boolean;
  onRequestSignIn: () => void;
  /** The session ended under a save: the app shows the sign-in dialog again. */
  onSessionExpired: () => void;
}

export interface WordBank {
  saved: ReadonlySet<string>;
  /** The latest save attempt per lemma: an answer for one word never touches another. */
  statuses: Readonly<Record<string, SaveStatus>>;
  save: (word: WordToSave) => void;
  /** The saved copy of this article, once a save of this session has made or found it. */
  documentId: string | null;
}

const NONE: ReadonlySet<string> = new Set();

/** Saving words of one article: the document first (upsert), then the word with its sentence. */
export function useWordBank(article: Extracted, link: BankLink): WordBank {
  const { csrfToken, signInOpen, onRequestSignIn, onSessionExpired } = link;
  const [saved, setSaved] = useState<ReadonlySet<string>>(NONE);
  const [statuses, setStatuses] = useState<WordBank["statuses"]>({});
  const [documentId, setDocumentId] = useState<string | null>(article.documentId ?? null);
  /**
   * Words waiting for a sign-in. Memory only: DR11 asked to duplicate the article in
   * localStorage, which is deliberately not done: the article does not survive a reload
   * anyway (the guest position is already stored), so nothing could read it back.
   */
  const pending = useRef<WordToSave[]>([]);
  const inflight = useRef(new Set<string>());
  const documentCache = useRef<{ sha: string; csrf: string; id: Promise<string> } | null>(null);

  useEffect(() => {
    setSaved(NONE);
    setDocumentId(article.documentId ?? null);
    if (csrfToken === null) return;
    const controller = new AbortController();
    let live = true;
    fetchSavedLemmas(controller.signal)
      .then((lemmas) => {
        // A word saved while the list was loading must not be dropped.
        if (live) setSaved((known) => new Set([...known, ...lemmas]));
      })
      .catch(() => undefined); // Highlights are a convenience: no message.
    return () => {
      live = false;
      controller.abort();
    };
  }, [csrfToken]);

  function ensureDocument(csrf: string): Promise<string> {
    // An article opened from the bank is already saved: its text never reached the client.
    if (article.documentId !== undefined) return Promise.resolve(article.documentId);
    const cached = documentCache.current;
    if (cached?.sha === article.text_sha256 && cached.csrf === csrf) return cached.id;
    const id = saveDocument(csrf, article);
    documentCache.current = { sha: article.text_sha256, csrf, id };
    id.catch(() => {
      if (documentCache.current?.id === id) documentCache.current = null;
    });
    return id;
  }

  async function run(word: WordToSave, csrf: string) {
    if (inflight.current.has(word.lemma)) return;
    inflight.current.add(word.lemma);
    const mark = (status: SaveStatus) => setStatuses((known) => ({ ...known, [word.lemma]: status }));
    mark("saving");
    try {
      const savedDocumentId = await ensureDocument(csrf);
      setDocumentId(savedDocumentId);
      await saveWord(csrf, word.lemma, {
        translation: word.translation,
        document_id: savedDocumentId,
        sentence: word.sentence,
      });
      setSaved((known) => new Set(known).add(word.lemma));
      mark("saved");
    } catch (caught) {
      if (isUnauthorized(caught)) {
        // The word waits for the next sign-in instead of being lost.
        wait(word);
        mark("idle");
        onSessionExpired();
      } else {
        mark(isDocumentLimit(caught) ? "limit" : "error");
      }
    } finally {
      inflight.current.delete(word.lemma);
    }
  }

  function wait(word: WordToSave) {
    pending.current = [...pending.current.filter((known) => known.lemma !== word.lemma), word];
  }

  function save(word: WordToSave) {
    if (csrfToken === null) {
      wait(word);
      onRequestSignIn();
      return;
    }
    void run(word, csrfToken);
  }

  // Signed in: a word that waited for the dialog is saved without another click.
  useEffect(() => {
    if (csrfToken === null || pending.current.length === 0) return;
    const words = pending.current;
    pending.current = [];
    for (const word of words) void run(word, csrfToken);
  }, [csrfToken]);

  // Dialog dismissed as a guest: the waiting word is dropped.
  useEffect(() => {
    if (signInOpen || csrfToken !== null) return;
    pending.current = [];
  }, [signInOpen, csrfToken]);

  return { saved, statuses, save, documentId };
}

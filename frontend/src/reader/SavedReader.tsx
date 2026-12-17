import { useEffect, useState, type ReactElement } from "react";

import { ApiRequestError } from "../api";
import { FlowShell } from "../components/FlowShell";
import { fetchDocument, isAbort, isUnauthorized, type Extracted } from "./api";
import type { BankLink } from "./bank";
import { Reader } from "./Reader";
import "./cabinet.css";

/** A saved article opened from the bank: loaded by id, so `/read/<id>` survives a reload (F5). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function SavedReader({
  documentId,
  bank,
  dialog,
  onHome,
  onCabinet,
  onReviewArticle,
  onLoadExpired,
}: {
  documentId: string;
  /** The same link as the imported article has: an ended session opens the sign-in dialog over the reader. */
  bank: BankLink;
  dialog: ReactElement | null;
  onHome: () => void;
  onCabinet: () => void;
  onReviewArticle: (documentId: string) => void;
  /** The session had ended before the article was loaded: nothing is open yet, so the app signs out. */
  onLoadExpired: () => void;
}) {
  const [state, setState] = useState<
    { status: "loading" } | { status: "missing" } | { status: "error" } | { status: "ready"; article: Extracted }
  >({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    // Anything that is not an id cannot be an article of this user.
    if (!UUID.test(documentId)) {
      setState({ status: "missing" });
      return;
    }
    setState({ status: "loading" });
    fetchDocument(documentId, controller.signal)
      .then((article) => setState({ status: "ready", article }))
      .catch((caught: unknown) => {
        if (isAbort(caught)) return;
        if (isUnauthorized(caught)) onLoadExpired();
        else if (caught instanceof ApiRequestError && (caught.status === 404 || caught.status === 422)) setState({ status: "missing" });
        else setState({ status: "error" });
      });
    return () => controller.abort();
  }, [documentId, attempt]);

  if (state.status === "ready") {
    return (
      <Reader
        article={state.article}
        onExit={onHome}
        bank={bank}
        dialog={dialog}
        onReviewArticle={onReviewArticle}
      />
    );
  }
  return (
    <FlowShell onHome={onHome}>
      {state.status === "loading" && (
        <div aria-busy="true">
          <p className="visually-hidden" role="status">
            Открываем статью…
          </p>
          <div className="skeleton" style={{ width: "60%", height: 36 }} aria-hidden="true" />
          <div className="skeleton" style={{ height: 160, marginTop: 16 }} aria-hidden="true" />
        </div>
      )}
      {state.status === "missing" && (
        <div role="alert" className="cabinet-error">
          <p>Статья не найдена: возможно, она удалена.</p>
          <button type="button" className="btn btn-secondary" onClick={onCabinet}>
            В кабинет
          </button>
        </div>
      )}
      {state.status === "error" && (
        <div role="alert" className="cabinet-error">
          <p>Не удалось открыть статью.</p>
          <button type="button" className="btn btn-secondary" onClick={() => setAttempt((count) => count + 1)}>
            Ещё раз
          </button>
          <button type="button" className="btn btn-ghost" onClick={onCabinet}>
            В кабинет
          </button>
        </div>
      )}
    </FlowShell>
  );
}

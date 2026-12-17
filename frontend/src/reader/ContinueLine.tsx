import { useEffect, useState } from "react";

import { fetchDocuments, isAbort, type DocumentItem } from "./api";
import "./review.css";

/**
 * DR3: «Продолжить: <статья>» under the import zone. A deliberate simplification: the newest saved
 * article by creation date, not the last one read (that needs `last_read_at` on the server: BACKLOG).
 * It opens where the server's position is.
 */
export function ContinueLine({ csrfToken, onOpen }: { csrfToken: string; onOpen: (id: string) => void }) {
  const [doc, setDoc] = useState<DocumentItem | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setDoc(null);
    fetchDocuments(controller.signal)
      .then((documents) => setDoc(documents[0] ?? null))
      .catch((caught: unknown) => {
        // A convenience line: a failure shows nothing instead of an error on the front page.
        if (!isAbort(caught)) setDoc(null);
      });
    return () => controller.abort();
  }, [csrfToken]);

  if (doc === null) return null;
  return (
    <span className="due-item">
      <span>Продолжить:</span>
      <button type="button" className="btn btn-secondary btn-sm button-sm" lang="en" onClick={() => onOpen(doc.id)}>
        {doc.title === "" ? "Без названия" : doc.title}
      </button>
    </span>
  );
}

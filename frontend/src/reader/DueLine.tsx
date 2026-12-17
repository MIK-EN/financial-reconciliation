import { useEffect, useState } from "react";

import { fetchWords, isAbort } from "./api";
import "./review.css";

/** DR3: «На сегодня: N · Повторить» under the import zone; only when something is due. */
export function DueLine({ csrfToken, onReview }: { csrfToken: string; onReview: () => void }) {
  const [due, setDue] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setDue(0);
    fetchWords({ due: true }, controller.signal)
      .then((words) => setDue(words.length))
      .catch((caught: unknown) => {
        // A convenience line: a failure shows nothing instead of an error on the front page.
        if (!isAbort(caught)) setDue(0);
      });
    return () => controller.abort();
  }, [csrfToken]);

  if (due === 0) return null;
  return (
    <p className="due-line body-3">
      <span>На сегодня: {due}</span>
      <button type="button" className="btn btn-secondary btn-sm button-sm" onClick={onReview}>
        Повторить
      </button>
    </p>
  );
}

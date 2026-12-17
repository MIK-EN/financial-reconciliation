import { useEffect, useState } from "react";

import { fetchDocumentId, fetchWords, isAbort } from "./api";
import { wordsCount } from "./cards";
import "./review.css";

/**
 * DR12: the end of the article. A signed-in reader sees how many words of this very article are
 * in the bank (the server counts: the article may have been read before) and can review them.
 * A guest sees nothing here: the sign-in invitation lives in the word popup.
 * `saved` changes whenever a word is saved in this session: the count is read again.
 */
export function ArticleEnd({
  csrfToken,
  sha,
  knownId,
  saved,
  onReview,
}: {
  csrfToken: string | null;
  sha: string;
  /** The article's id when this session has saved it; otherwise it is looked up by the text hash. */
  knownId: string | null;
  saved: number;
  onReview: (documentId: string) => void;
}) {
  const [found, setFound] = useState<{ id: string; count: number } | null>(null);

  useEffect(() => {
    if (csrfToken === null) {
      setFound(null);
      return;
    }
    const controller = new AbortController();
    async function run() {
      const id = knownId ?? (await fetchDocumentId(sha, controller.signal));
      if (id === null) return setFound(null);
      const words = await fetchWords({ documentId: id }, controller.signal);
      setFound({ id, count: words.length });
    }
    run().catch((caught: unknown) => {
      if (!isAbort(caught)) setFound(null); // The block is a convenience: no error message.
    });
    return () => controller.abort();
  }, [csrfToken, sha, knownId, saved]);

  if (found === null || found.count === 0) return null;
  return (
    <section className="reader-end" aria-labelledby="reader-end-title">
      <h2 id="reader-end-title" className="title-1">
        Из этой статьи вы сохранили {wordsCount(found.count)}
      </h2>
      <button type="button" className="btn btn-primary button-md" onClick={() => onReview(found.id)}>
        Повторить их
      </button>
    </section>
  );
}

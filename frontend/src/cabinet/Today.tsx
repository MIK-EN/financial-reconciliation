import { fetchWords } from "../reader/api";
import { wordsCount } from "../reader/cards";
import { LoadError, Skeleton } from "./states";
import { useList } from "./useList";

/** `version` changes when a word was deleted elsewhere on the page: the count is read again. */
export function Today({ onReview, version }: { onReview: () => void; version: number }) {
  const { load, retry } = useList((signal) => fetchWords({ due: true }, signal), version);
  return (
    <section className="cabinet-section" aria-labelledby="cabinet-today">
      <h2 id="cabinet-today" className="heading-6">
        На сегодня
      </h2>
      {load.status === "loading" && <Skeleton rows={1} />}
      {load.status === "error" && <LoadError what="повторения" onRetry={retry} />}
      {load.status === "ready" &&
        (load.data.length > 0 ? (
          <p className="cabinet-today">
            <span className="body-3">К повторению: {wordsCount(load.data.length)}</span>
            <button type="button" className="btn btn-primary btn-sm button-sm" onClick={onReview}>
              Повторить
            </button>
          </p>
        ) : (
          <p className="body-6 muted">На сегодня всё.</p>
        ))}
    </section>
  );
}

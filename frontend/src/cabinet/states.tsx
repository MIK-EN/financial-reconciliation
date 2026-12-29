import { ApiRequestError } from "../api";
import "../reader/cabinet.css";

export function Skeleton({ rows }: { rows: number }) {
  return (
    <div className="cabinet-rows" aria-hidden="true">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="skeleton cabinet-skeleton" />
      ))}
    </div>
  );
}

export function LoadError({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <div role="alert" className="cabinet-error">
      <p>Не удалось загрузить {what}.</p>
      <button type="button" className="btn btn-secondary btn-sm button-sm" onClick={onRetry}>
        Ещё раз
      </button>
    </div>
  );
}

/** The failure of a delete or a save: a 404 means the thing is already gone, which is what was asked. */
export function alreadyGone(caught: unknown): boolean {
  return caught instanceof ApiRequestError && caught.status === 404;
}

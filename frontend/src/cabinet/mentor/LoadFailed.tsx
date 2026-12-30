/**
 * Stays on the screen while the retry runs, so the focus stays on its button;
 * a repeated failure changes the text back, and the alert speaks again.
 */
export function LoadFailed({ what, busy, onRetry }: { what: string; busy: boolean; onRetry: () => void }) {
  return (
    <div role="alert" className="cabinet-error">
      <p>{busy ? "Загружаем…" : `Не удалось загрузить ${what}.`}</p>
      <button type="button" className="btn btn-secondary btn-sm button-sm" aria-disabled={busy} onClick={onRetry}>
        Повторить
      </button>
    </div>
  );
}

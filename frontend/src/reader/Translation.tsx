import { memo, useEffect, useRef, useState, type RefObject } from "react";

import { TranslationQueue, type ParagraphTranslation, type TranslateControl } from "./translate";

/** One queue per translator and article; `tick` changes whenever a result arrives. */
export function useTranslationQueue(
  translator: TranslateControl["translator"],
  texts: (string | null)[],
  active: boolean,
): TranslationQueue | null {
  const [queue, setQueue] = useState<TranslationQueue | null>(null);
  const [, setTick] = useState(0);
  useEffect(() => {
    if (translator === null) {
      setQueue(null);
      return;
    }
    const made = new TranslationQueue(translator, texts, () => setTick((value) => value + 1));
    setQueue(made);
    return () => made.dispose();
  }, [translator, texts]);
  useEffect(() => queue?.pause(!active), [queue, active]);
  return queue;
}

/** Paragraphs are translated as they come near the screen, not all at once. */
export function useVisibleTranslation(root: RefObject<HTMLElement | null>, queue: TranslationQueue | null): void {
  useEffect(() => {
    const element = root.current;
    if (queue === null || element === null) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          queue.request(Number((entry.target as HTMLElement).dataset.translation));
          observer.unobserve(entry.target);
        }
      },
      { rootMargin: "300px 0px" },
    );
    element.querySelectorAll("[data-translation]").forEach((cell) => observer.observe(cell));
    return () => observer.disconnect();
  }, [root, queue]);
}

/** The translation of one paragraph: a quiet helper next to the original, never clickable words. */
export const TranslationCell = memo(function TranslationCell({
  index,
  code,
  result,
  onRetry,
}: {
  index: number;
  /** A code block keeps its row height but has nothing to translate. */
  code: boolean;
  result: ParagraphTranslation | undefined;
  onRetry: (index: number) => void;
}) {
  // One element for every state: the focus that «Ещё раз» hands to the cell survives the result.
  const cell = useRef<HTMLParagraphElement>(null);
  const again = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (result?.state === "error" && !result.final && document.activeElement === cell.current) {
      again.current?.focus({ preventScroll: true });
    }
  }, [result]);
  if (code) return <div className="reader-translation" data-translation={index} aria-hidden="true" />;
  const waiting = result === undefined || result.state === "loading";
  return (
    <p
      ref={cell}
      tabIndex={-1}
      className="reader-translation body-3 muted"
      lang="ru"
      data-translation={index}
      aria-busy={waiting}
    >
      {result?.state === "done" ? result.text : null}
      {result?.state === "error" ? (
        <>
          {result.final ? (
            "Абзац слишком длинный для перевода"
          ) : (
            <>
              Не удалось перевести ·{" "}
              <button
                ref={again}
                type="button"
                className="reader-retry"
                onClick={() => {
                  onRetry(index);
                  cell.current?.focus({ preventScroll: true });
                }}
              >
                Ещё раз
              </button>
            </>
          )}
        </>
      ) : null}
      {waiting ? <span className="reader-translation-skeleton" aria-hidden="true" /> : null}
    </p>
  );
});

/** Offer, progress, cancel and hide: the one place that controls the translation. */
export function TranslateBar({ control }: { control: TranslateControl }) {
  const { phase, progress, start, cancel, hide } = control;
  const bar = useRef<HTMLDivElement>(null);
  const acted = useRef(false);
  // A button that vanishes under the keyboard user must hand the focus to its successor.
  useEffect(() => {
    if (!acted.current) return;
    if (phase !== "loading") acted.current = false;
    // The model can arrive while the reader is in a word popup: that focus is not taken away.
    const focus = document.activeElement;
    if (focus !== null && focus !== document.body && !bar.current?.contains(focus)) return;
    bar.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  }, [phase]);
  function act(action: () => void) {
    acted.current = true;
    action();
  }
  if (phase === "off") return null;
  // While it is being checked the line is empty but keeps its height: nothing below it jumps.
  return (
    <div className="reader-translate body-6" ref={bar}>
      {phase === "unsupported" ? (
        <p className="muted">Перевод текста доступен в Chrome на компьютере</p>
      ) : null}
      {phase === "offer" ? (
        <button type="button" className="btn btn-secondary btn-sm button-sm" onClick={() => act(start)}>
          Перевести текст
        </button>
      ) : null}
      {/* Always in the DOM, so that a screen reader registers it before the text appears. */}
      <p className="muted reader-translate-status" role="status">
        {phase === "loading"
          ? `Готовим перевод… первый раз до минуты${progress === null ? "" : ` · ${Math.floor(progress * 10) * 10}%`}`
          : phase === "failed"
            ? "Не удалось подготовить перевод"
            : ""}
      </p>
      {phase === "loading" ? (
        <button type="button" className="btn btn-ghost btn-sm button-sm" onClick={() => act(cancel)}>
          Отмена
        </button>
      ) : null}
      {phase === "failed" ? (
        <button type="button" className="btn btn-secondary btn-sm button-sm" onClick={() => act(start)}>
          Ещё раз
        </button>
      ) : null}
      {phase === "active" ? (
        <button type="button" className="btn btn-ghost btn-sm button-sm" onClick={() => act(hide)}>
          Скрыть перевод
        </button>
      ) : null}
    </div>
  );
}

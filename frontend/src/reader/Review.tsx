import { useEffect, useRef, useState } from "react";

import { FlowShell } from "../components/FlowShell";
import { fetchWords, isAbort, isStaleReview, isUnauthorized, reviewWord, type BankWord } from "./api";
import { intervalHint, RATINGS, splitSentence, wordsCount, type Rating } from "./cards";
import "./review.css";

type Load =
  | { status: "loading" }
  | { status: "error" }
  /** Nothing is due: `total` words exist in the scope, `later` of them wait for their time. */
  | { status: "idle"; total: number; later: number }
  | { status: "ready" };

function laterCount(words: BankWord[]): number {
  const now = Date.now();
  return words.filter((word) => new Date(word.due_at).getTime() > now).length;
}

function Sentence({ word }: { word: BankWord }) {
  if (word.sentence === null) return null;
  const parts = splitSentence(word.sentence, word.lemma);
  return (
    <p className="body-3 review-sentence" lang="en">
      {parts === null ? (
        word.sentence
      ) : (
        <>
          {parts[0]}
          <mark className="review-mark">{parts[1]}</mark>
          {parts[2]}
        </>
      )}
    </p>
  );
}

/**
 * The review screen (DR17): the queue is the due words, or every word of one article when
 * `documentId` is set (the end-of-article "Повторить их"), one card at a time, a flow driven by one focus: Space shows the back, 1-4 rate.
 */
export function Review({
  csrfToken,
  documentId,
  onHome,
  onSessionExpired,
}: {
  csrfToken: string;
  documentId: string | null;
  onHome: () => void;
  onSessionExpired: () => void;
}) {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [queue, setQueue] = useState<BankWord[]>([]);
  const [index, setIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [saving, setSaving] = useState(false);
  /** The rating that did not reach the server, so "Повторить" sends the same one. */
  const [failed, setFailed] = useState<Rating | null>(null);
  /** Words rated by this screen; a word that was rated elsewhere meanwhile (409) is not counted. */
  const [reviewed, setReviewed] = useState<ReadonlySet<string>>(new Set());
  const inflight = useRef(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const cardRef = useRef<HTMLElement>(null);
  const keyHandler = useRef<(event: KeyboardEvent) => void>(() => undefined);

  useEffect(() => {
    const controller = new AbortController();
    setLoad({ status: "loading" });
    setQueue([]);
    setIndex(0);
    setRevealed(false);
    setFailed(null);
    setReviewed(new Set());
    async function run() {
      try {
        // An article is reviewed as a whole; without one, only what is due.
        const first = await fetchWords({ due: documentId === null, documentId }, controller.signal);
        if (first.length > 0) {
          setQueue(first);
          setLoad({ status: "ready" });
          return;
        }
        const all = documentId === null ? await fetchWords({}, controller.signal) : first;
        setLoad({ status: "idle", total: all.length, later: laterCount(all) });
      } catch (caught) {
        if (isAbort(caught) || controller.signal.aborted) return;
        if (isUnauthorized(caught)) onSessionExpired();
        else setLoad({ status: "error" });
      }
    }
    void run();
    return () => controller.abort();
    // The session callback is read once per load: a new identity must not reload the queue.
  }, [csrfToken, documentId, attempt]);

  const card = queue[index];
  const finished = load.status === "ready" && card === undefined;

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, []);

  // After a card is rated or the back is shown, the old focus target is gone: keep focus in the flow.
  useEffect(() => {
    if (card !== undefined && (index > 0 || revealed)) cardRef.current?.focus({ preventScroll: true });
  }, [index, revealed, card === undefined]);

  useEffect(() => {
    if (finished) headingRef.current?.focus({ preventScroll: true });
  }, [finished]);

  async function rate(rating: Rating) {
    if (card === undefined || inflight.current) return;
    inflight.current = true;
    setSaving(true);
    setFailed(null);
    const advance = () => {
      setRevealed(false);
      setIndex((at) => at + 1);
    };
    try {
      const updated = await reviewWord(csrfToken, card.id, rating, card.review_count);
      setReviewed((known) => new Set(known).add(card.id));
      // "Не вспомнил" comes back at the end of this session with the state the server now holds.
      if (rating === 1) {
        const again = { ...updated, sentence: card.sentence, document_title: card.document_title };
        setQueue((known) => [...known, again]);
      }
      advance();
    } catch (caught) {
      // Rated elsewhere meanwhile (another tab, a double press): nothing to tell, go on.
      if (isStaleReview(caught)) advance();
      // A deliberate choice: an expired session leaves for the home page without the sign-in dialog.
      else if (isUnauthorized(caught)) onSessionExpired();
      else setFailed(rating);
    } finally {
      inflight.current = false;
      setSaving(false);
    }
  }

  keyHandler.current = (event) => {
    if (card === undefined || event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
    // A focused control keeps its own keys (Space presses "На главную"); the card and the page do not.
    const target = event.target as Element;
    if (target.closest("button, [role='button'], a, input, textarea, select") !== null) return;
    if (event.key === " " && !revealed) {
      event.preventDefault();
      setRevealed(true);
    } else if (revealed && ["1", "2", "3", "4"].includes(event.key)) {
      event.preventDefault();
      void rate(Number(event.key) as Rating);
    }
  };
  useEffect(() => {
    const listener = (event: KeyboardEvent) => keyHandler.current(event);
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, []);

  const home = (
    <button type="button" className="btn btn-ghost btn-sm button-sm" onClick={onHome}>
      На главную
    </button>
  );

  let body;
  if (load.status === "loading") {
    body = (
      <>
        <p className="visually-hidden" role="status">
          Загружаем слова…
        </p>
        <div className="stack-12" aria-hidden="true">
          <div className="skeleton" style={{ width: 96, height: 16 }} />
          <div className="skeleton" style={{ height: 200, borderRadius: 16 }} />
        </div>
      </>
    );
  } else if (load.status === "error") {
    body = (
      <div className="message message-error body-6" role="alert">
        <div className="review-error">
          <p>Не удалось загрузить слова</p>
          <button type="button" className="btn btn-secondary btn-sm button-sm" onClick={() => setAttempt((n) => n + 1)}>
            Повторить
          </button>
        </div>
      </div>
    );
  } else if (load.status === "idle") {
    body =
      load.total === 0 && documentId !== null ? (
        <p className="title-1" role="status">
          В этой статье пока нет сохранённых слов
        </p>
      ) : load.total === 0 ? (
        <div className="stack-12" role="status">
          <p className="title-1">Здесь появятся слова из ваших статей</p>
          <a
            className="title-3"
            href="/"
            onClick={(event) => {
              event.preventDefault();
              onHome();
            }}
          >
            Прочитать статью
          </a>
        </div>
      ) : (
        <p className="title-1" role="status">
          На сегодня всё.
          {load.later > 0 ? ` Дальше — ${wordsCount(load.later)}` : ""}
        </p>
      );
  } else if (card === undefined) {
    body = (
      <p className="title-1" role="status">
        {reviewed.size > 0
          ? `Повторено ${wordsCount(reviewed.size)} · Следующие повторения запланированы`
          : "Эти слова уже повторены в другом окне"}
      </p>
    );
  } else {
    const position = `${index + 1} из ${queue.length}`;
    body = (
      <>
        <p className="caption-1 muted" aria-hidden="true">
          {position}
        </p>
        <section ref={cardRef} tabIndex={-1} className="review-card">
          <p className="heading-3 review-lemma" lang="en">
            {card.lemma}
          </p>
          {revealed ? (
            <div className="review-back stack-12">
              <p className="title-1" lang="ru">
                {card.translation}
              </p>
              <Sentence word={card} />
              {card.document_title === null ? null : (
                <p className="caption-1 muted">{card.document_title}</p>
              )}
            </div>
          ) : (
            <button
              type="button"
              className="btn btn-primary button-md"
              aria-keyshortcuts="Space"
              onClick={() => setRevealed(true)}
            >
              Показать
            </button>
          )}
        </section>
        {revealed ? (
          <div role="group" aria-label="Оценка" className="review-rates">
            {RATINGS.map(({ rating, name }) => {
              const hint = intervalHint(card, rating);
              return (
                <button
                  key={rating}
                  type="button"
                  className={saving ? "btn btn-secondary review-rate is-busy" : "btn btn-secondary review-rate"}
                  aria-disabled={saving}
                  aria-keyshortcuts={String(rating)}
                  onClick={() => void rate(rating)}
                >
                  <span className="button-md">{name}</span>
                  <span className="caption-1 muted">{hint}</span>
                </button>
              );
            })}
          </div>
        ) : (
          <p className="caption-1 muted">Пробел — показать, затем 1–4 — оценка</p>
        )}
        {failed === null ? null : (
          <div className="message message-error body-6" role="alert">
            <div className="review-error">
              <p>Не сохранилось</p>
              <button type="button" className="btn btn-secondary btn-sm button-sm" onClick={() => void rate(failed)}>
                Повторить
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return (
    <FlowShell onHome={onHome} headerAction={home}>
      <h1 ref={headingRef} tabIndex={-1} className="heading-4 review-title">
        Повторение
      </h1>
      {/* Always in the page, so the first card is announced too; the focused card itself is not labelled. */}
      <p className="visually-hidden" aria-live="polite" aria-atomic="true">
        {load.status !== "ready" || card === undefined
          ? ""
          : revealed
            ? `Перевод: ${card.translation}`
            : `Слово ${index + 1} из ${queue.length}: ${card.lemma}`}
      </p>
      {body}
    </FlowShell>
  );
}

import { useRef, useState } from "react";

import { Check } from "../components/Icons";
import type { Topic } from "./catalog";
import { difficultWords, knownCount, shuffleRemaining, startRound, type Round } from "./round";

interface StudyProps {
  topic: Topic;
  round: Round;
  onChange: (round: Round) => void;
}

export function Study({ topic, round, onChange }: StudyProps) {
  const [flipped, setFlipped] = useState(false);
  const cardButton = useRef<HTMLButtonElement>(null);
  const position = round.answers.length;
  const count = round.order.length;
  const card = topic.cards.find(([word]) => word === round.order[position]);
  const difficult = difficultWords(round);
  const known = knownCount(topic, round);

  function advance(next: Round) {
    setFlipped(false);
    onChange(next);
    cardButton.current?.focus({ preventScroll: true });
  }

  function grade(answer: boolean) {
    advance({ ...round, answers: [...round.answers, answer] });
  }

  return (
    <>
      <h1 className="heading-3" tabIndex={-1}>{topic.title}</h1>
      {card ? (
        <div className="stack-16">
          <div className="study-toolbar">
            <span className="button-md" aria-live="polite">{position + 1} из {count}</span>
            <button
              type="button"
              className="btn btn-ghost btn-sm button-sm"
              disabled={count - position < 2}
              onClick={() => advance(shuffleRemaining(round))}
            >
              <svg className="icon" width="18" height="18" viewBox="0 0 24 24" fill="none"
                stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 6h2c6 0 7 12 13 12h3m-3-3 3 3-3 3M3 18h2c2 0 3-1 5-4m4-5c1-2 2-3 4-3h3m-3-3 3 3-3 3" />
              </svg>
              Перемешать
            </button>
          </div>
          <progress className="study-progress" aria-label="Оценено за раунд" value={position} max={count} />
          <button
            type="button"
            ref={cardButton}
            className="study-card"
            aria-pressed={flipped}
            onClick={() => setFlipped(!flipped)}
          >
            <span className="caption-3 muted">{flipped ? "Перевод" : "Английский"}</span>
            <span className="study-word stack-16" aria-live="polite">
              {flipped ? (
                <>
                  <span className="heading-3">{card[1]}</span>
                  <span className="body-7 muted" lang="en">{card[2]}</span>
                </>
              ) : <span className="heading-2" lang="en">{card[0]}</span>}
            </span>
            <span className="button-sm muted">Перевернуть карточку</span>
          </button>
          <div className="study-grades">
            <button type="button" className="btn btn-secondary button-md" disabled={!flipped} onClick={() => grade(false)}>
              Ещё учу
            </button>
            <button type="button" className="btn btn-primary button-md" disabled={!flipped} onClick={() => grade(true)}>
              <Check /> Знаю
            </button>
          </div>
          <p className="body-6 muted study-hint">
            {flipped ? "Удалось вспомнить перевод?" : "Вспомните перевод и нажмите на карточку для проверки."}
          </p>
        </div>
      ) : (
        <div className="card stack-16">
          <h2 className="heading-5" role="status">
            {difficult.length ? "Раунд завершён" : "Все слова выучены!"}
          </h2>
          <p className="title-2">Знаю {known} из {topic.cards.length}</p>
          <progress className="study-progress" value={known} max={topic.cards.length} aria-label="Выучено в теме" />
          <div className="actions">
            {difficult.length > 0 && (
              <button type="button" className="btn btn-marker button-md"
                onClick={() => advance({ order: difficult, answers: [] })}>
                Повторить сложные ({difficult.length})
              </button>
            )}
            <button type="button" className="btn btn-secondary button-md" onClick={() => advance(startRound(topic))}>
              Пройти заново
            </button>
          </div>
        </div>
      )}
    </>
  );
}

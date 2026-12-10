import { useState } from "react";

import { ArrowRight } from "../components/Icons";
import { topics, type Topic } from "./catalog";
import { knownCount, loadRound, saveRound, type Round } from "./round";
import { Study } from "./Study";
import "./vocabulary.css";

interface VocabularyProps {
  userId: string;
  view: string | null;
  navigate: (view: string | null) => void;
}

const total = topics.reduce((sum, topic) => sum + topic.cards.length, 0);

export function Vocabulary({ userId, view, navigate }: VocabularyProps) {
  const [rounds, setRounds] = useState<Record<string, Round>>(() =>
    Object.fromEntries(topics.map((topic) => [topic.id, loadRound(userId, topic)])),
  );
  const [storageFailed, setStorageFailed] = useState(false);
  const known = (topic: Topic) => knownCount(topic, rounds[topic.id]!);
  const learned = topics.reduce((sum, topic) => sum + known(topic), 0);
  const selected = topics.find((topic) => topic.id === view);

  function update(topic: Topic, round: Round) {
    setRounds({ ...rounds, [topic.id]: round });
    if (!saveRound(userId, topic, round)) setStorageFailed(true);
  }

  if (view === null) {
    return (
      <button type="button" className="study-entry" onClick={() => navigate("topics")}>
        <span className="stack-16">
          <span className="caption-3">{topics.length} тем · {total} слов</span>
          <span className="heading-4">Карточки для заучивания</span>
          <span className="body-3">Вспоминайте перевод и повторяйте сложные слова.</span>
          <span className="btn btn-primary button-md">Выбрать тему <ArrowRight /></span>
        </span>
        <span className="study-deck" aria-hidden="true">
          <span className="heading-5" lang="en">code</span>
        </span>
      </button>
    );
  }

  return (
    <section className="study">
      <button
        type="button"
        className="study-back button-sm"
        onClick={() => navigate(selected ? "topics" : null)}
      >
        <ArrowRight size={16} /> {selected ? "К темам" : "В кабинет"}
      </button>
      {storageFailed && (
        <p role="status" className="message message-warning body-6">
          Не удалось сохранить прогресс. Он доступен, пока открыт кабинет.
        </p>
      )}
      {selected ? (
        <Study
          key={selected.id}
          topic={selected}
          round={rounds[selected.id]!}
          onChange={(next) => update(selected, next)}
        />
      ) : (
        <>
          <div className="stack-12">
            <h1 className="heading-3">Карточки для заучивания</h1>
            <p className="body-3 muted">Выберите тему. В каждой по 20 слов с примерами.</p>
          </div>
          <div className="stack-12">
            <div className="meter-row title-4">
              <span>Выучено слов</span><strong>{learned} из {total}</strong>
            </div>
            <progress className="study-progress" value={learned} max={total} aria-label="Выучено слов" />
          </div>
          <ul className="study-topics" aria-label="Темы">
            {topics.map((topic, index) => (
              <li key={topic.id}>
                <button type="button" className="study-topic" onClick={() => navigate(topic.id)}>
                  <span className="study-number button-md">{String(index + 1).padStart(2, "0")}</span>
                  <span className="study-description stack-4">
                    <span className="button-md">{topic.title}</span>
                    <span className="body-6 muted" lang="en">
                      {topic.cards.slice(0, 3).map(([word]) => word).join(" · ")}
                    </span>
                  </span>
                  <span className="caption-1 muted">
                    {known(topic)} из {topic.cards.length}
                  </span>
                  <ArrowRight />
                </button>
              </li>
            ))}
          </ul>
          {!storageFailed && <p className="body-6 muted">Прогресс сохраняется в этом браузере.</p>}
        </>
      )}
    </section>
  );
}

import { useEffect, useRef, useState } from "react";

import { ArrowRight } from "../../components/Icons";
import type { Topic } from "../../vocabulary/catalog";
import { knownCount, loadRound, saveRound, type Round } from "../../vocabulary/round";
import { Study } from "../../vocabulary/Study";
import { Skeleton } from "../states";
import { listLessonCards, type LessonCardSet } from "./api";
import { canTakeFocus } from "./focus";
import { LoadFailed } from "./LoadFailed";
import { useLoad } from "./useLoad";
import "../../vocabulary/vocabulary.css";
import "./student-cards.css";

/** The revision is part of the id, so progress on changed cards starts again. */
const topicOf = (set: LessonCardSet): Topic => ({
  id: `set:${set.id}:${set.revision}`,
  title: set.title,
  cards: set.cards.map((card) => [card.front, card.back, ""]),
});

/** The sets assigned to a student: their list, or the one being studied. */
export function StudentCards({
  userId,
  setId,
  onOpen,
  onExpired,
}: {
  userId: string;
  setId: string | null;
  onOpen: (setId: string | null) => void;
  onExpired: () => void;
}) {
  const { data, failure, retrying, recovered, retry, refresh } = useLoad(listLessonCards, onExpired);
  const [rounds, setRounds] = useState<Record<string, Round>>({});
  const [storageFailed, setStorageFailed] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const section = useRef<HTMLElement>(null);
  // The open set as it was found: reading again never breaks a round; changes show at the next opening.
  const [held, setHeld] = useState<{ id: string; set: LessonCardSet | undefined } | null>(null);
  if (setId === null) {
    if (held !== null) setHeld(null);
  } else if (data !== null && held?.id !== setId) {
    setHeld({ id: setId, set: data.find((item) => item.id === setId) });
  }
  const roundOf = (topic: Topic) => rounds[topic.id] ?? loadRound(userId, topic);

  // The retry button is gone: the heading takes the focus, or the way back if there is none.
  useEffect(() => {
    if (recovered > 0 && canTakeFocus(null)) {
      const title = section.current?.querySelector<HTMLElement>("h1, h2");
      (title ?? back.current)?.focus();
    }
  }, [recovered]);

  // The teacher may have changed the sets: read them again on a move and on return to the tab.
  const reread = useRef(refresh);
  reread.current = refresh;
  const shown = useRef(setId);
  useEffect(() => {
    if (shown.current === setId) return;
    shown.current = setId;
    reread.current();
    // The control that led here is gone.
    if (canTakeFocus(null)) (setId === null ? heading : back).current?.focus();
  }, [setId]);
  useEffect(() => {
    const returned = () => document.visibilityState === "visible" && reread.current();
    document.addEventListener("visibilitychange", returned);
    return () => document.removeEventListener("visibilitychange", returned);
  }, []);

  const failed = failure !== null && <LoadFailed what="карточки" busy={retrying} onRetry={retry} />;
  const announcement = (
    <p className="visually-hidden" role="status">
      {recovered > 0 ? "Карточки загружены." : ""}
    </p>
  );

  if (setId !== null) {
    const set = held?.id === setId ? held.set : undefined;
    const topic = set && topicOf(set);
    return (
      <section ref={section} className="study student-cards">
        <button ref={back} type="button" className="study-back button-sm" onClick={() => onOpen(null)}>
          <ArrowRight size={16} /> В кабинет
        </button>
        {storageFailed && (
          <p role="status" className="message message-warning body-6">
            Не удалось сохранить прогресс. Он доступен, пока открыт кабинет.
          </p>
        )}
        {failed ||
          (held?.id !== setId ? (
            <Skeleton rows={2} />
          ) : !topic ? (
            <p className="body-3" role="status">
              Этот набор карточек больше недоступен. Возможно, преподаватель снял назначение или удалил его.
            </p>
          ) : topic.cards.length === 0 ? (
            <>
              <h1 className="heading-3" tabIndex={-1}>{topic.title}</h1>
              <p className="body-6 muted">В этом наборе пока нет карточек.</p>
            </>
          ) : (
            <Study
              key={topic.id}
              topic={topic}
              round={roundOf(topic)}
              onChange={(next) => {
                setRounds((known) => ({ ...known, [topic.id]: next }));
                if (!saveRound(userId, topic, next)) setStorageFailed(true);
              }}
            />
          ))}
        {announcement}
      </section>
    );
  }

  return (
    <section ref={section} className="card stack-16 student-cards" aria-labelledby="student-cards-title">
      <h2 ref={heading} id="student-cards-title" className="heading-6" tabIndex={-1}>
        Карточки для заучивания
      </h2>
      {failed ||
        (data === null ? (
          <Skeleton rows={2} />
        ) : data.length === 0 ? (
          <p className="body-6 muted">Преподаватель пока не назначил карточки.</p>
        ) : (
          <ul className="study-topics">
            {data.map((set, index) => {
              const topic = topicOf(set);
              const total = topic.cards.length;
              return (
                <li key={set.id}>
                  <button type="button" className="study-topic" onClick={() => onOpen(set.id)}>
                    <span className="study-number button-md">{String(index + 1).padStart(2, "0")}</span>
                    <span className="button-md">{set.title}</span>
                    <span className="caption-1 muted">
                      {total === 0 ? "Нет карточек" : `Выучено ${knownCount(topic, roundOf(topic))} из ${total}`}
                    </span>
                    <ArrowRight />
                  </button>
                </li>
              );
            })}
          </ul>
        ))}
      {announcement}
    </section>
  );
}

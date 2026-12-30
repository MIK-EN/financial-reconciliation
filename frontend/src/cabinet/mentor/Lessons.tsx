import { useEffect, useId, useRef } from "react";

import { Skeleton } from "../states";
import { listLessons, type TeacherLessons } from "./api";
import { canTakeFocus } from "./focus";
import { LoadFailed } from "./LoadFailed";
import { useLoad } from "./useLoad";
import "./lessons.css";

/** A student's teachers: the call of each and the boards, all opened in a new tab. */
export function Lessons({ onExpired }: { onExpired: () => void }) {
  const { data, failure, retrying, recovered, retry, refresh } = useLoad(listLessons, onExpired);
  const heading = useRef<HTMLHeadingElement>(null);

  // The tab may have been open for days: on return, read the links again, so that
  // «Подключиться» never leads to a meeting the teacher has replaced.
  const reread = useRef(refresh);
  reread.current = refresh;
  useEffect(() => {
    const returned = () => document.visibilityState === "visible" && reread.current();
    document.addEventListener("visibilitychange", returned);
    return () => document.removeEventListener("visibilitychange", returned);
  }, []);

  // The retry button is gone: the heading of what was loaded takes the focus.
  useEffect(() => {
    if (recovered > 0 && canTakeFocus(null)) heading.current?.focus();
  }, [recovered]);

  return (
    <section className="card stack-16 lessons" aria-labelledby="lessons-title">
      <h2 ref={heading} id="lessons-title" className="heading-6" tabIndex={-1}>
        Занятия
      </h2>
      {failure !== null ? (
        <LoadFailed what="занятия" busy={retrying} onRetry={retry} />
      ) : data === null ? (
        <Skeleton rows={2} />
      ) : data.length === 0 ? (
        <p className="body-6 muted">У вас пока нет преподавателя. Отправьте ему код ученика из блока ниже.</p>
      ) : (
        // No teacher id in the answer: the first link keeps a block and its focus in place.
        data.map((teacher, index) => (
          <Teacher key={teacher.call?.id ?? teacher.boards[0]?.id ?? index} teacher={teacher} />
        ))
      )}
      <p className="visually-hidden" role="status">
        {recovered > 0 ? "Занятия загружены." : ""}
      </p>
    </section>
  );
}

function Teacher({ teacher }: { teacher: TeacherLessons }) {
  const title = useId();
  const join = useId();
  const { call, boards } = teacher;
  return (
    <section className="stack-12 lessons-teacher" aria-labelledby={title}>
      <h3 id={title} className="title-2">
        {teacher.teacher_name ?? "Ваш преподаватель"}
      </h3>
      {call && (
        <a
          className="btn btn-primary button-lg lessons-join"
          href={call.url}
          target="_blank"
          rel="noopener noreferrer"
          id={join}
          // Several teachers: the name tells the buttons apart.
          aria-labelledby={`${join} ${title}`}
        >
          Подключиться к занятию
        </a>
      )}
      {boards.length > 0 && (
        <div className="stack-4">
          <p className="title-4 muted">Доски</p>
          <ul className="mentor-list" aria-label="Доски">
            {boards.map((board) => (
              <li key={board.id}>
                <a className="body-3 lessons-board" href={board.url} target="_blank" rel="noopener noreferrer">
                  {board.title}
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
      {!call && boards.length === 0 && <p className="body-6 muted">Преподаватель пока ничего не назначил.</p>}
    </section>
  );
}

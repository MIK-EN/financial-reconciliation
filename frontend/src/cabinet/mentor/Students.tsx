import { useEffect, useRef, useState } from "react";

import { Skeleton } from "../states";
import { AddStudent } from "./AddStudent";
import { listStudents, type Student } from "./api";
import { ROLE_REVOKED } from "./errors";
import { canTakeFocus } from "./focus";
import { LoadFailed } from "./LoadFailed";
import { StudentRow } from "./StudentRow";
import { useLoad } from "./useLoad";

export function Students({
  csrfToken,
  onExpired,
  onList,
}: {
  csrfToken: string;
  onExpired: () => void;
  /** The list as shown, for the sections that assign to students. */
  onList: (students: Student[] | null) => void;
}) {
  const { data, setData, failure, retrying, recovered, retry, refresh } = useLoad(listStudents, onExpired);
  const [notice, setNotice] = useState("");
  const title = useRef<HTMLHeadingElement>(null);
  const [removals, setRemovals] = useState(0);

  useEffect(() => onList(data), [data, onList]);

  // The row with the focus is gone: the heading of the list takes it.
  useEffect(() => {
    if (removals > 0 && canTakeFocus(null)) title.current?.focus();
  }, [removals]);

  useEffect(() => {
    if (recovered === 0) return;
    setNotice("Список учеников загружен.");
    if (canTakeFocus(null)) title.current?.focus();
  }, [recovered]);

  const update = (change: (students: Student[]) => Student[]) =>
    setData((current) => current && change(current));

  function removed(id: string, message: string) {
    update((students) => students.filter((student) => student.student_id !== id));
    setNotice(message);
    setRemovals((count) => count + 1);
  }

  return (
    <section className="card stack-16 mentor-students" aria-labelledby="students-title">
      <h2 id="students-title" className="heading-6" ref={title} tabIndex={-1}>
        Ученики
      </h2>
      {failure === "teacher_required" ? (
        <p className="message message-error body-6" role="alert">
          {ROLE_REVOKED}
        </p>
      ) : failure !== null ? (
        <LoadFailed what="список учеников" busy={retrying} onRetry={retry} />
      ) : data === null ? (
        <Skeleton rows={2} />
      ) : (
        <>
          {data.length === 0 ? (
            <p className="body-6 muted">
              Пока нет учеников. Попросите у ученика код из его кабинета и добавьте его ниже.
            </p>
          ) : (
            <ul className="mentor-list" aria-label="Список учеников">
              {data.map((student) => (
                <StudentRow
                  key={student.student_id}
                  student={student}
                  csrfToken={csrfToken}
                  onExpired={onExpired}
                  onStart={() => setNotice("")}
                  onRenamed={(renamed) => {
                    update((students) =>
                      students.map((item) => (item.student_id === renamed.student_id ? renamed : item)),
                    );
                    setNotice(`Имя изменено: «${renamed.display_name}».`);
                  }}
                  onRemoved={(message) => removed(student.student_id, message)}
                />
              ))}
            </ul>
          )}
          <AddStudent
            csrfToken={csrfToken}
            onExpired={onExpired}
            onStart={() => setNotice("")}
            onStale={refresh}
            onAdded={(student) => {
              // A refresh may have brought the new row already.
              update((students) => [...students.filter((item) => item.student_id !== student.student_id), student]);
              setNotice(`Ученик «${student.display_name}» добавлен.`);
            }}
          />
        </>
      )}
      <p className="body-6 muted" role="status">
        {notice}
      </p>
    </section>
  );
}

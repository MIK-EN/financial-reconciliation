import { useEffect, useRef, useState } from "react";

import { Skeleton } from "../states";
import { CardSets } from "./CardSets";
import { getProfile, type Student } from "./api";
import { canTakeFocus } from "./focus";
import { Links } from "./Links";
import { Lessons } from "./Lessons";
import { LoadFailed } from "./LoadFailed";
import { StudentCode } from "./StudentCode";
import { Students } from "./Students";
import { useLoad } from "./useLoad";
import "./mentor.css";

/** What the cabinet shows depends on the role: a teacher's students or a student's code. */
export function MentorSection({ csrfToken, onExpired }: { csrfToken: string; onExpired: () => void }) {
  const { data, failure, retrying, recovered, retry } = useLoad(getProfile, onExpired);
  const section = useRef<HTMLDivElement>(null);
  const [students, setStudents] = useState<Student[] | null>(null);

  // The retry button is gone: the heading of what was loaded takes the focus.
  useEffect(() => {
    if (recovered > 0 && canTakeFocus(null)) section.current?.querySelector("h2")?.focus();
  }, [recovered]);

  return (
    <div ref={section} className="mentor-section">
      {failure !== null ? (
        <LoadFailed what="кабинет" busy={retrying} onRetry={retry} />
      ) : data === null ? (
        <Skeleton rows={2} />
      ) : data.role === "teacher" ? (
        <div className="stack-16">
          <Students csrfToken={csrfToken} onExpired={onExpired} onList={setStudents} />
          <Links kind="board" students={students} csrfToken={csrfToken} onExpired={onExpired} />
          <Links kind="call" students={students} csrfToken={csrfToken} onExpired={onExpired} />
          <CardSets students={students} csrfToken={csrfToken} onExpired={onExpired} />
        </div>
      ) : (
        <div className="stack-16">
          <Lessons onExpired={onExpired} />
          <StudentCode code={data.student_code} />
        </div>
      )}
      <p className="visually-hidden" role="status">
        {recovered > 0 ? "Кабинет загружен." : ""}
      </p>
    </div>
  );
}

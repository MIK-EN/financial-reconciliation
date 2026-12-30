import { useEffect, useRef } from "react";

import { Skeleton } from "../states";
import { getProfile } from "./api";
import { canTakeFocus } from "./focus";
import { LoadFailed } from "./LoadFailed";
import { StudentCode } from "./StudentCode";
import { Students } from "./Students";
import { useLoad } from "./useLoad";
import "./mentor.css";

/** What the cabinet shows depends on the role: a teacher's students or a student's code. */
export function MentorSection({ csrfToken, onExpired }: { csrfToken: string; onExpired: () => void }) {
  const { data, failure, retrying, recovered, retry } = useLoad(getProfile, onExpired);
  const section = useRef<HTMLDivElement>(null);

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
        <Students csrfToken={csrfToken} onExpired={onExpired} />
      ) : (
        <StudentCode code={data.student_code} />
      )}
      <p className="visually-hidden" role="status">
        {recovered > 0 ? "Кабинет загружен." : ""}
      </p>
    </div>
  );
}

import { useEffect, useRef, useState } from "react";

import type { Student } from "./api";
import { canTakeFocus } from "./focus";

/** The notice and the focus of a section whose items are assigned to students. */
export function useSection(students: Student[] | null, refresh: () => void, recovered: number, loaded: string) {
  const [notice, setNotice] = useState("");
  const [removals, setRemovals] = useState(0);
  const title = useRef<HTMLHeadingElement>(null);

  // The server drops the assignments of a removed student: read the items again.
  const ids = students?.map((student) => student.student_id).sort().join() ?? null;
  const seen = useRef(ids);
  useEffect(() => {
    if (ids === null) return;
    if (seen.current !== null && seen.current !== ids) refresh();
    seen.current = ids;
  }, [ids]);

  // The row with the focus is gone: the heading of the section takes it.
  useEffect(() => {
    if (removals > 0 && canTakeFocus(null)) title.current?.focus();
  }, [removals]);

  useEffect(() => {
    if (recovered === 0) return;
    setNotice(loaded);
    if (canTakeFocus(null)) title.current?.focus();
  }, [recovered]);

  function removed(message: string) {
    setNotice(message);
    setRemovals((count) => count + 1);
  }

  return { title, notice, setNotice, removed };
}

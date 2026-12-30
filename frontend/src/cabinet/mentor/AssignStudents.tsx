import { useEffect, useState } from "react";

import type { Student } from "./api";
import { useFormRefocus } from "./focus";
import { useAction } from "./useAction";

export function AssignStudents({
  title,
  assigned,
  students,
  onSend,
  onCancel,
  onGone,
  onExpired,
}: {
  title: string;
  assigned: string[];
  students: Student[];
  /** What the teacher changed: the student id and whether the box is on. */
  onSend: (edits: Map<string, boolean>) => Promise<void>;
  onCancel: () => void;
  onGone: () => void;
  onExpired: () => void;
}) {
  const [edits, setEdits] = useState(() => new Map<string, boolean>());
  const { form, fail } = useFormRefocus();
  const { error, busy, run } = useAction(onExpired, fail, onGone);

  // Only on opening: a student added later must not pull the focus here.
  useEffect(() => {
    form.current?.querySelector<HTMLElement>('input, button[type="button"]')?.focus();
  }, [form]);

  return (
    <form
      ref={form}
      className="stack-12 mentor-form"
      onSubmit={(event) => {
        event.preventDefault();
        void run(() => onSend(edits));
      }}
    >
      <fieldset className="stack-12 mentor-choice" disabled={busy}>
        <legend className="title-4">Кому назначить «{title}»</legend>
        {students.length === 0 ? (
          <p className="body-6 muted">Сначала добавьте учеников.</p>
        ) : (
          students.map((student) => (
            <label key={student.student_id} className="body-3">
              <input
                type="checkbox"
                checked={edits.get(student.student_id) ?? assigned.includes(student.student_id)}
                onChange={(event) => setEdits(new Map(edits).set(student.student_id, event.target.checked))}
              />
              <span>{student.display_name}</span>
            </label>
          ))
        )}
      </fieldset>
      {error === null ? null : (
        <p className="caption-4 field-error" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        {students.length > 0 && (
          <button className="btn btn-primary btn-sm button-sm" type="submit" disabled={busy}>
            Сохранить
          </button>
        )}
        <button className="btn btn-ghost btn-sm button-sm" type="button" disabled={busy} onClick={onCancel}>
          Отмена
        </button>
      </div>
    </form>
  );
}

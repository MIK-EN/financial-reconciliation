import { type FormEvent, useEffect, useRef, useState } from "react";

import { errorCode, NAME_MAX, removeStudent, renameStudent, sessionEnded, type Student } from "./api";
import { studentErrorMessage } from "./errors";
import { canTakeFocus, useFormRefocus } from "./focus";
import { useAlive } from "./useAlive";

type Mode = "view" | "rename" | "remove";

export function StudentRow({
  student,
  csrfToken,
  onExpired,
  onStart,
  onRenamed,
  onRemoved,
}: {
  student: Student;
  csrfToken: string;
  onExpired: () => void;
  onStart: () => void;
  onRenamed: (student: Student) => void;
  onRemoved: (message: string) => void;
}) {
  const [mode, setMode] = useState<Mode>("view");
  const [name, setName] = useState(student.display_name);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [blank, setBlank] = useState(false);
  const item = useRef<HTMLLIElement>(null);
  const alive = useAlive();
  const sending = useRef(false);
  // The button that opened the form or the question gets the focus back.
  const opener = useRef<"rename" | "remove" | null>(null);
  const renameButton = useRef<HTMLButtonElement>(null);
  const removeButton = useRef<HTMLButtonElement>(null);
  const { form, fail } = useFormRefocus();

  useEffect(() => {
    if (mode !== "view" || opener.current === null) return;
    if (canTakeFocus(item.current)) {
      (opener.current === "rename" ? renameButton : removeButton).current?.focus();
    }
    opener.current = null;
  }, [mode]);

  function open(next: "rename" | "remove") {
    onStart();
    opener.current = next;
    setName(student.display_name);
    setError(null);
    setBlank(false);
    setMode(next);
  }

  async function run(action: () => Promise<void>) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (caught) {
      if (sessionEnded(caught)) return alive() ? onExpired() : undefined;
      if (errorCode(caught) === "student_not_found") return onRemoved("Этого ученика уже нет в списке.");
      setError(studentErrorMessage(caught));
      fail();
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim()) {
      setError("Введите имя ученика.");
      setBlank(true);
      fail();
      return;
    }
    void run(async () => {
      onRenamed(await renameStudent(csrfToken, student.student_id, name.trim()));
      setMode("view");
    });
  }

  const cancel = (
    <button
      className="btn btn-ghost btn-sm button-sm"
      type="button"
      // The safe answer takes the focus when the question opens.
      autoFocus={mode === "remove"}
      disabled={busy}
      onClick={() => setMode("view")}
    >
      Отмена
    </button>
  );
  const alert = error === null ? null : (
    <p id={`rename-error-${student.student_id}`} className="caption-4 field-error" role="alert">
      {error}
    </p>
  );

  return (
    <li ref={item} className="mentor-row">
      {mode === "rename" ? (
        <form ref={form} className="stack-12 mentor-form" onSubmit={save} noValidate>
          <label className="field">
            <span className="title-4">Новое имя</span>
            <input
              className="input"
              value={name}
              maxLength={NAME_MAX}
              autoComplete="off"
              autoFocus
              disabled={busy}
              aria-invalid={blank}
              aria-describedby={blank ? `rename-error-${student.student_id}` : undefined}
              onChange={(event) => {
                setName(event.target.value);
                if (blank) {
                  setBlank(false);
                  setError(null);
                }
              }}
            />
          </label>
          {alert}
          <div className="actions">
            <button className="btn btn-primary btn-sm button-sm" type="submit" disabled={busy}>
              Сохранить
            </button>
            {cancel}
          </div>
        </form>
      ) : mode === "remove" ? (
        <form
          ref={form}
          className="stack-12"
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () => {
              await removeStudent(csrfToken, student.student_id);
              onRemoved(`Ученик «${student.display_name}» убран из списка.`);
            });
          }}
        >
          <p className="body-3 mentor-name">Убрать «{student.display_name}» из списка?</p>
          {alert}
          <div className="actions">
            <button className="btn btn-primary btn-sm button-sm" type="submit" disabled={busy}>
              Да, убрать
            </button>
            {cancel}
          </div>
        </form>
      ) : (
        <>
          <span className="title-3 mentor-name">{student.display_name}</span>
          <div className="actions">
            <button
              ref={renameButton}
              className="btn btn-secondary btn-sm button-sm"
              type="button"
              aria-label={`Переименовать ${student.display_name}`}
              onClick={() => open("rename")}
            >
              Переименовать
            </button>
            <button
              ref={removeButton}
              className="btn btn-ghost btn-sm button-sm"
              type="button"
              aria-label={`Убрать ${student.display_name}`}
              onClick={() => open("remove")}
            >
              Убрать
            </button>
          </div>
        </>
      )}
    </li>
  );
}

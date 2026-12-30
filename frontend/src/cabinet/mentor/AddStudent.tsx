import { type FormEvent, useEffect, useRef, useState } from "react";

import { WarningCircle } from "../../components/Icons";
import { addStudent, errorCode, NAME_MAX, sessionEnded, type Student } from "./api";
import { studentErrorMessage } from "./errors";
import { canTakeFocus, useFormRefocus } from "./focus";
import { useAlive } from "./useAlive";

type Field = "code" | "name";

export function AddStudent({
  csrfToken,
  onExpired,
  onStart,
  onStale,
  onAdded,
}: {
  csrfToken: string;
  onExpired: () => void;
  onStart: () => void;
  /** The list on the screen is behind the server. */
  onStale: () => void;
  onAdded: (student: Student) => void;
}) {
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [invalid, setInvalid] = useState<Field | null>(null);
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState(0);
  const sending = useRef(false);
  const codeInput = useRef<HTMLInputElement>(null);
  const { form, fail } = useFormRefocus();
  const alive = useAlive();

  useEffect(() => {
    if (added > 0 && canTakeFocus(form.current)) codeInput.current?.focus();
  }, [added, form]);

  function refuse(message: string, field: Field | null) {
    setError(message);
    setInvalid(field);
    fail();
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current) return;
    onStart();
    setError(null);
    setInvalid(null);
    if (!code.trim()) return refuse("Введите код ученика.", "code");
    if (!name.trim()) return refuse("Введите имя ученика.", "name");
    sending.current = true;
    setBusy(true);
    try {
      const student = await addStudent(csrfToken, code.trim(), name.trim());
      setCode("");
      setName("");
      onAdded(student);
      setAdded((count) => count + 1);
    } catch (caught) {
      if (sessionEnded(caught)) return alive() ? onExpired() : undefined;
      // An answer lost on the way leaves the student added but not shown.
      if (errorCode(caught) === "student_already_added") onStale();
      const wrongCode = ["student_not_found", "student_already_added", "own_code"];
      refuse(studentErrorMessage(caught), wrongCode.includes(errorCode(caught) ?? "") ? "code" : null);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <form ref={form} className="stack-16 mentor-form" onSubmit={(event) => void handleSubmit(event)} noValidate>
      <label className="field">
        <span className="title-4">Код ученика</span>
        <input
          ref={codeInput}
          className="input"
          value={code}
          maxLength={32}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          disabled={busy}
          aria-invalid={invalid === "code"}
          aria-describedby={invalid === "code" ? "add-student-error" : undefined}
          onChange={(event) => setCode(event.target.value)}
        />
      </label>
      <label className="field">
        <span className="title-4">Имя ученика</span>
        <input
          className="input"
          value={name}
          maxLength={NAME_MAX}
          autoComplete="off"
          disabled={busy}
          aria-invalid={invalid === "name"}
          aria-describedby={invalid === "name" ? "add-student-error" : undefined}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      {error === null ? null : (
        <p id="add-student-error" className="message message-error body-6" role="alert">
          <WarningCircle />
          {error}
        </p>
      )}
      <div className="actions">
        <button className="btn btn-primary button-md" type="submit" disabled={busy}>
          Добавить ученика
        </button>
      </div>
    </form>
  );
}

import { type ReactNode, useEffect, useRef, useState } from "react";

import type { Student } from "./api";
import { AssignStudents } from "./AssignStudents";
import { canTakeFocus, useFormRefocus } from "./focus";
import { useAction } from "./useAction";

const ACTIONS = { edit: "Изменить", assign: "Назначить", remove: "Удалить" };
type Mode = keyof typeof ACTIONS;

/** An item of a list with its own forms: change, assign to students, delete. */
export function ItemRow({
  name,
  view,
  below,
  extra,
  warning,
  edit,
  assign,
  onDelete,
  onGone: gone,
  onExpired,
  onStart,
}: {
  name: string;
  view: ReactNode;
  /** Stays on the screen whatever form of the item is open. */
  below?: ReactNode;
  /** A button of the item before the common ones. */
  extra?: ReactNode;
  /** What else goes away with the item. */
  warning?: string;
  edit: (close: () => void) => ReactNode;
  assign?: {
    ids: string[];
    /** null until the list of students is loaded. */
    students: Student[] | null;
    /** What the server has now; undefined when the item is gone. */
    fresh: () => Promise<string[] | undefined>;
    save: (ids: string[]) => Promise<void>;
    onOpen: () => void;
  };
  onDelete: () => Promise<void>;
  /** `code` is the server's, when it says what is gone. */
  onGone: (code?: string) => void;
  onExpired: () => void;
  onStart: () => void;
}) {
  const [mode, setMode] = useState<Mode | null>(null);
  const item = useRef<HTMLLIElement>(null);
  const under = useRef<HTMLDivElement>(null);
  // The button that opened the form or the question gets the focus back.
  const opener = useRef<Mode | null>(null);
  const { form, fail } = useFormRefocus();
  const { error, setError, busy, run } = useAction(onExpired, fail, gone);

  useEffect(() => {
    if (mode !== null || opener.current === null) return;
    if (canTakeFocus(item.current) && !under.current?.contains(document.activeElement)) {
      item.current?.querySelector<HTMLElement>(`[data-action="${opener.current}"]`)?.focus();
    }
    opener.current = null;
  }, [mode]);

  const close = () => setMode(null);
  const actions = (Object.keys(ACTIONS) as Mode[]).filter((action) => action !== "assign" || assign);

  return (
    <li ref={item} className="mentor-row">
      {mode === "edit" ? (
        edit(close)
      ) : mode === "assign" && assign?.students ? (
        <AssignStudents
          title={name}
          assigned={assign.ids}
          students={assign.students}
          onCancel={close}
          onGone={gone}
          onExpired={onExpired}
          onSend={async (edits) => {
            // The edits go on top of what the server has now, not of what the form opened with.
            const fresh = await assign.fresh();
            if (!fresh) return gone();
            const ids = new Set(fresh);
            for (const [id, on] of edits) {
              if (!on) ids.delete(id);
              else if (assign.students?.some((student) => student.student_id === id)) ids.add(id);
            }
            await assign.save([...ids]);
            close();
          }}
        />
      ) : mode === "remove" ? (
        <form
          ref={form}
          className="stack-12"
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () => {
              await onDelete();
            });
          }}
        >
          <p className="body-3 mentor-name">Удалить «{name}»?</p>
          {warning && <p className="body-6 muted">{warning}</p>}
          {error === null ? null : (
            <p className="caption-4 field-error" role="alert">
              {error}
            </p>
          )}
          <div className="actions">
            <button className="btn btn-primary btn-sm button-sm" type="submit" disabled={busy}>
              Да, удалить
            </button>
            <button className="btn btn-ghost btn-sm button-sm" type="button" autoFocus disabled={busy} onClick={close}>
              Отмена
            </button>
          </div>
        </form>
      ) : (
        <>
          {view}
          <div className="actions">
            {extra}
            {actions.map((action) => (
              <button
                key={action}
                data-action={action}
                className={`btn ${action === "remove" ? "btn-ghost" : "btn-secondary"} btn-sm button-sm`}
                type="button"
                aria-label={`${ACTIONS[action]} ${name}`}
                disabled={action === "assign" && !assign?.students}
                onClick={() => {
                  onStart();
                  opener.current = action;
                  setError(null);
                  if (action === "assign") assign?.onOpen();
                  setMode(action);
                }}
              >
                {ACTIONS[action]}
              </button>
            ))}
          </div>
        </>
      )}
      <div ref={under} className="mentor-below">
        {below}
      </div>
    </li>
  );
}

export function AssignedNames({ students, ids }: { students: Student[] | null; ids: string[] }) {
  if (!students) return null;
  const names = students.filter((student) => ids.includes(student.student_id));
  return (
    <p className="body-6 muted">
      {names.length === 0 ? "Никому не назначено." : `Ученики: ${names.map((student) => student.display_name).join(", ")}`}
    </p>
  );
}

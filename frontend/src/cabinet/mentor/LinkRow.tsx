import { useEffect, useRef, useState } from "react";

import type { Student } from "./api";
import { AssignStudents } from "./AssignStudents";
import { canTakeFocus, useFormRefocus } from "./focus";
import { LABELS, LinkForm } from "./LinkForm";
import { assignLink, deleteLink, listLinks, type TeacherLink, updateLink } from "./linksApi";
import { useAction } from "./useAction";

const ACTIONS = { edit: "Изменить", assign: "Назначить", remove: "Удалить" };
type Mode = keyof typeof ACTIONS;

export function LinkRow({
  link,
  students,
  csrfToken,
  onExpired,
  onStart,
  onChanged,
  onRemoved,
  onOutdated,
}: {
  link: TeacherLink;
  /** null until the list of students is loaded. */
  students: Student[] | null;
  csrfToken: string;
  onExpired: () => void;
  onStart: () => void;
  onChanged: (link: TeacherLink, notice: string, assigned: boolean) => void;
  onRemoved: (notice: string) => void;
  /** Another tab may have changed the links: read them again. */
  onOutdated: () => void;
}) {
  const [mode, setMode] = useState<Mode | null>(null);
  const item = useRef<HTMLLIElement>(null);
  // The button that opened the form or the question gets the focus back.
  const opener = useRef<Mode | null>(null);
  const { form, fail } = useFormRefocus();
  const gone = () => onRemoved("Этой ссылки уже нет в списке.");
  const { error, setError, busy, run } = useAction(onExpired, fail, gone);

  useEffect(() => {
    if (mode !== null || opener.current === null) return;
    if (canTakeFocus(item.current)) {
      item.current?.querySelector<HTMLElement>(`[data-action="${opener.current}"]`)?.focus();
    }
    opener.current = null;
  }, [mode]);

  const close = () => setMode(null);
  const names = students?.filter((student) => link.student_ids.includes(student.student_id));

  return (
    <li ref={item} className="mentor-row">
      {mode === "edit" ? (
        <LinkForm
          labels={LABELS[link.kind]}
          initial={link}
          onCancel={close}
          onGone={gone}
          onExpired={onExpired}
          onSend={async (title, url, opened) => {
            const changes = {
              ...(title === opened.title ? {} : { title }),
              ...(url === opened.url ? {} : { url }),
            };
            if (Object.keys(changes).length > 0) {
              onChanged(await updateLink(csrfToken, link.id, changes), `Сохранено: «${title}».`, false);
            }
            close();
          }}
        />
      ) : mode === "assign" && students !== null ? (
        <AssignStudents
          title={link.title}
          assigned={link.student_ids}
          students={students}
          onCancel={close}
          onGone={gone}
          onExpired={onExpired}
          onSend={async (edits) => {
            // The edits go on top of what the server has now, not of what the form opened with.
            const fresh = (await listLinks()).find((item) => item.id === link.id);
            if (!fresh) return gone();
            const ids = new Set(fresh.student_ids);
            for (const [id, on] of edits) {
              if (!on) ids.delete(id);
              else if (students.some((student) => student.student_id === id)) ids.add(id);
            }
            const saved = await assignLink(csrfToken, link.id, [...ids]);
            const done = ids.size > 0 ? "Ученики назначены" : "Назначения сняты";
            onChanged(saved, `${done}: «${saved.title}».`, true);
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
              await deleteLink(csrfToken, link.id);
              onRemoved(`Удалено: «${link.title}».`);
            });
          }}
        >
          <p className="body-3">Удалить «{link.title}»?</p>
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
          <div className="mentor-name">
            <p className="title-3">{link.title}</p>
            <a className="body-6" href={link.url} target="_blank" rel="noopener noreferrer">
              {link.url}
            </a>
            {names && (
              <p className="body-6 muted">
                {names.length === 0
                  ? "Никому не назначено."
                  : `Ученики: ${names.map((student) => student.display_name).join(", ")}`}
              </p>
            )}
          </div>
          <div className="actions">
            {(Object.keys(ACTIONS) as Mode[]).map((action) => (
              <button
                key={action}
                data-action={action}
                className={`btn ${action === "remove" ? "btn-ghost" : "btn-secondary"} btn-sm button-sm`}
                type="button"
                aria-label={`${ACTIONS[action]} ${link.title}`}
                disabled={action === "assign" && students === null}
                onClick={() => {
                  onStart();
                  opener.current = action;
                  setError(null);
                  if (action === "assign") onOutdated();
                  setMode(action);
                }}
              >
                {ACTIONS[action]}
              </button>
            ))}
          </div>
        </>
      )}
    </li>
  );
}

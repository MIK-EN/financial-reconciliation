import { useEffect, useRef, useState } from "react";

import { Skeleton } from "../states";
import type { Student } from "./api";
import { ROLE_REVOKED } from "./errors";
import { canTakeFocus } from "./focus";
import { LABELS, LinkForm } from "./LinkForm";
import { LinkRow } from "./LinkRow";
import { createLink, type LinkKind, listLinks, type TeacherLink } from "./linksApi";
import { LoadFailed } from "./LoadFailed";
import { useLoad } from "./useLoad";

const TEXTS = {
  board: {
    heading: "Доски",
    list: "Список досок",
    what: "список досок",
    empty: "Пока нет досок.",
    loaded: "Список досок загружен.",
    hint: null,
  },
  call: {
    heading: "Ссылки на звонки",
    list: "Список ссылок на звонки",
    what: "ссылки на звонки",
    empty: "Пока нет ссылок на звонки.",
    loaded: "Ссылки на звонки загружены.",
    hint: "У ученика одна ссылка на звонок: новая заменит прежнюю.",
  },
};

export function Links({
  kind,
  students,
  csrfToken,
  onExpired,
}: {
  kind: LinkKind;
  students: Student[] | null;
  csrfToken: string;
  onExpired: () => void;
}) {
  const texts = TEXTS[kind];
  const { data, setData, failure, retrying, recovered, retry, refresh } = useLoad(listLinks, onExpired);
  const [notice, setNotice] = useState("");
  const [removals, setRemovals] = useState(0);
  const title = useRef<HTMLHeadingElement>(null);
  const links = data?.filter((link) => link.kind === kind);

  // The server drops the assignments of a removed student: read the links again.
  const ids = students?.map((student) => student.student_id).sort().join() ?? null;
  const seen = useRef(ids);
  useEffect(() => {
    if (ids === null) return;
    if (seen.current !== null && seen.current !== ids) refresh();
    seen.current = ids;
  }, [ids]);

  useEffect(() => {
    if (removals > 0 && canTakeFocus(null)) title.current?.focus();
  }, [removals]);

  useEffect(() => {
    if (recovered === 0) return;
    setNotice(texts.loaded);
    if (canTakeFocus(null)) title.current?.focus();
  }, [recovered]);

  const update = (change: (links: TeacherLink[]) => TeacherLink[]) =>
    setData((current) => current && change(current));

  function changed(next: TeacherLink, message: string, assigned: boolean) {
    update((all) => all.map((link) => (link.id === next.id ? next : link)));
    setNotice(message);
    // A call link takes its students away from the earlier one.
    if (assigned) refresh();
  }

  return (
    <section className="card stack-16 mentor-students" aria-labelledby={`${kind}-links-title`}>
      <h2 id={`${kind}-links-title`} className="heading-6" ref={title} tabIndex={-1}>
        {texts.heading}
      </h2>
      {failure === "teacher_required" ? (
        <p className="message message-error body-6" role="alert">
          {ROLE_REVOKED}
        </p>
      ) : failure !== null ? (
        <LoadFailed what={texts.what} busy={retrying} onRetry={retry} />
      ) : !links ? (
        <Skeleton rows={2} />
      ) : (
        <>
          {texts.hint && <p className="body-6 muted">{texts.hint}</p>}
          {links.length === 0 ? (
            <p className="body-6 muted">{texts.empty}</p>
          ) : (
            <ul className="mentor-list" aria-label={texts.list}>
              {links.map((link) => (
                <LinkRow
                  key={link.id}
                  link={link}
                  students={students}
                  csrfToken={csrfToken}
                  onExpired={onExpired}
                  onStart={() => setNotice("")}
                  onChanged={changed}
                  onOutdated={refresh}
                  onRemoved={(message) => {
                    update((all) => all.filter((item) => item.id !== link.id));
                    setNotice(message);
                    setRemovals((count) => count + 1);
                  }}
                />
              ))}
            </ul>
          )}
          <LinkForm
            labels={LABELS[kind]}
            onStart={() => setNotice("")}
            onExpired={onExpired}
            onSend={async (name, url) => {
              const link = await createLink(csrfToken, kind, name, url).catch((caught: unknown) => {
                // The answer may be lost after the link was stored: show it, or it gets added twice.
                if (caught instanceof TypeError) refresh();
                throw caught;
              });
              // A refresh may have brought the new row already.
              update((all) => [...all.filter((item) => item.id !== link.id), link]);
              setNotice(`Добавлено: «${link.title}».`);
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

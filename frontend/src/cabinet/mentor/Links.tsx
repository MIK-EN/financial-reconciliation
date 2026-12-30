import { Skeleton } from "../states";
import type { Student } from "./api";
import { ROLE_REVOKED } from "./errors";
import { FieldsForm } from "./FieldsForm";
import { AssignedNames, ItemRow } from "./ItemRow";
import {
  assignLink,
  createLink,
  deleteLink,
  type LinkKind,
  listLinks,
  TITLE_MAX,
  type TeacherLink,
  updateLink,
  URL_MAX,
} from "./linksApi";
import { LoadFailed } from "./LoadFailed";
import { useLoad } from "./useLoad";
import { useSection } from "./useSection";

const fields = (title: string, url: string) => [
  { label: title, max: TITLE_MAX, empty: "Введите название." },
  { label: url, max: URL_MAX, empty: "Нужна ссылка, начинающаяся с https://.", url: true as const },
];
const FIELDS = {
  board: { inputs: fields("Название доски", "Ссылка на доску"), add: "Добавить доску" },
  call: { inputs: fields("Название звонка", "Ссылка на звонок"), add: "Добавить ссылку" },
};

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
  const { title, notice, setNotice, removed } = useSection(students, refresh, recovered, texts.loaded);
  const links = data?.filter((link) => link.kind === kind);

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
              {links.map((link) => {
                const gone = () => {
                  update((all) => all.filter((item) => item.id !== link.id));
                  removed("Этой ссылки уже нет в списке.");
                };
                return (
                  <ItemRow
                    key={link.id}
                    name={link.title}
                    onStart={() => setNotice("")}
                    onExpired={onExpired}
                    onGone={gone}
                    onDelete={async () => {
                      await deleteLink(csrfToken, link.id);
                      update((all) => all.filter((item) => item.id !== link.id));
                      removed(`Удалено: «${link.title}».`);
                    }}
                    view={
                      <div className="mentor-name">
                        <p className="title-3">{link.title}</p>
                        <a className="body-6" href={link.url} target="_blank" rel="noopener noreferrer">
                          {link.url}
                        </a>
                        <AssignedNames students={students} ids={link.student_ids} />
                      </div>
                    }
                    edit={(close) => (
                      <FieldsForm
                        fields={FIELDS[link.kind].inputs}
                        initial={[link.title, link.url]}
                        onCancel={close}
                        onGone={gone}
                        onExpired={onExpired}
                        onSend={async ([name, url], opened) => {
                          const changes = {
                            ...(name === opened[0] ? {} : { title: name }),
                            ...(url === opened[1] ? {} : { url }),
                          };
                          if (Object.keys(changes).length > 0) {
                            changed(await updateLink(csrfToken, link.id, changes), `Сохранено: «${name}».`, false);
                          }
                          close();
                        }}
                      />
                    )}
                    assign={{
                      ids: link.student_ids,
                      students,
                      onOpen: refresh,
                      fresh: async () => (await listLinks()).find((item) => item.id === link.id)?.student_ids,
                      save: async (chosen) => {
                        const saved = await assignLink(csrfToken, link.id, chosen);
                        const done = chosen.length > 0 ? "Ученики назначены" : "Назначения сняты";
                        changed(saved, `${done}: «${saved.title}».`, true);
                      },
                    }}
                  />
                );
              })}
            </ul>
          )}
          <FieldsForm
            fields={FIELDS[kind].inputs}
            addLabel={FIELDS[kind].add}
            onStart={() => setNotice("")}
            onExpired={onExpired}
            onSend={async ([name, url]) => {
              const link = await createLink(csrfToken, kind, name!, url!).catch((caught: unknown) => {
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

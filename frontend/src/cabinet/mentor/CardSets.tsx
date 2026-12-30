import { useState } from "react";

import { Skeleton } from "../states";
import type { Student } from "./api";
import { CardList } from "./CardList";
import {
  assignSet,
  cardErrorMessage,
  type CardSet,
  createSet,
  deleteSet,
  listSets,
  renameSet,
  SET_TITLE_MAX,
} from "./cardsApi";
import { ROLE_REVOKED } from "./errors";
import { FieldsForm } from "./FieldsForm";
import { AssignedNames, ItemRow } from "./ItemRow";
import { LoadFailed } from "./LoadFailed";
import { useLoad } from "./useLoad";
import { useSection } from "./useSection";

const FIELDS = [{ label: "Название блока", max: SET_TITLE_MAX, empty: "Введите название." }];

export function CardSets({
  students,
  csrfToken,
  onExpired,
}: {
  students: Student[] | null;
  csrfToken: string;
  onExpired: () => void;
}) {
  const { data, setData, failure, retrying, recovered, retry, refresh } = useLoad(listSets, onExpired);
  const { title, notice, setNotice, removed } = useSection(students, refresh, recovered, "Блоки карточек загружены.");
  const [open, setOpen] = useState<Record<string, boolean>>({});

  const update = (change: (sets: CardSet[]) => CardSet[]) => setData((current) => current && change(current));
  const drop = (id: string) => update((sets) => sets.filter((item) => item.id !== id));

  // Answers may come out of order: show this one now, then read what the server ended with.
  function changed(next: CardSet, message: string) {
    update((sets) => sets.map((item) => (item.id === next.id ? next : item)));
    setNotice(message);
    refresh();
  }

  // From what is shown now: the deletion may end after other changes.
  function cardRemoved(setId: string, cardId: string, message: string) {
    update((sets) =>
      sets.map((item) =>
        item.id === setId ? { ...item, cards: item.cards.filter((card) => card.id !== cardId) } : item,
      ),
    );
    setNotice(message);
    refresh();
  }

  /** The answer to a new item may be lost after it was stored: show it, or it gets added twice. */
  const reread = (caught: unknown): never => {
    if (caught instanceof TypeError) refresh();
    throw caught;
  };

  return (
    <section className="card stack-16 mentor-students" aria-labelledby="card-sets-title">
      <h2 id="card-sets-title" className="heading-6" ref={title} tabIndex={-1}>
        Карточки
      </h2>
      {failure === "teacher_required" ? (
        <p className="message message-error body-6" role="alert">
          {ROLE_REVOKED}
        </p>
      ) : failure !== null ? (
        <LoadFailed what="блоки карточек" busy={retrying} onRetry={retry} />
      ) : data === null ? (
        <Skeleton rows={2} />
      ) : (
        <>
          {data.length === 0 ? (
            <p className="body-6 muted">Пока нет блоков.</p>
          ) : (
            <ul className="mentor-list" aria-label="Список блоков">
              {data.map((set) => {
                const gone = () => {
                  drop(set.id);
                  removed("Этого блока уже нет в списке.");
                };
                return (
                  <ItemRow
                    key={set.id}
                    name={set.title}
                    onStart={() => setNotice("")}
                    onExpired={onExpired}
                    onGone={gone}
                    onDelete={async () => {
                      await deleteSet(csrfToken, set.id);
                      drop(set.id);
                      removed(`Удалено: «${set.title}».`);
                    }}
                    warning={`Вместе с блоком удалятся и его карточки: ${set.cards.length}.`}
                    view={
                      <div className="mentor-name">
                        <p className="title-3">{set.title}</p>
                        <p className="body-6 muted">Карточек: {set.cards.length}</p>
                        <AssignedNames students={students} ids={set.student_ids} />
                      </div>
                    }
                    extra={
                      <button
                        className="btn btn-secondary btn-sm button-sm"
                        type="button"
                        aria-label={`Карточки ${set.title}`}
                        aria-expanded={open[set.id] === true}
                        onClick={() => setOpen((now) => ({ ...now, [set.id]: !now[set.id] }))}
                      >
                        Карточки
                      </button>
                    }
                    below={
                      // Once opened the cards are only hidden: typed text and late answers stay.
                      set.id in open && (
                        <div className="mentor-panel" hidden={!open[set.id]}>
                          <CardList
                            set={set}
                            csrfToken={csrfToken}
                            onExpired={onExpired}
                            onStart={() => setNotice("")}
                            onChanged={changed}
                            onRemoved={(cardId, message) => cardRemoved(set.id, cardId, message)}
                            onFailed={reread}
                            onGone={gone}
                          />
                        </div>
                      )
                    }
                    edit={(close) => (
                      <FieldsForm
                        fields={FIELDS}
                        initial={[set.title]}
                        describe={cardErrorMessage}
                        onCancel={close}
                        onGone={gone}
                        onExpired={onExpired}
                        onSend={async ([name], opened) => {
                          if (name !== opened[0]) {
                            changed(await renameSet(csrfToken, set.id, name!), `Сохранено: «${name}».`);
                          }
                          close();
                        }}
                      />
                    )}
                    assign={{
                      ids: set.student_ids,
                      students,
                      onOpen: refresh,
                      fresh: async () => (await listSets()).find((item) => item.id === set.id)?.student_ids,
                      save: async (chosen) => {
                        const done = chosen.length > 0 ? "Ученики назначены" : "Назначения сняты";
                        changed(await assignSet(csrfToken, set.id, chosen), `${done}: «${set.title}».`);
                      },
                    }}
                  />
                );
              })}
            </ul>
          )}
          <FieldsForm
            fields={FIELDS}
            addLabel="Добавить блок"
            describe={cardErrorMessage}
            onStart={() => setNotice("")}
            onExpired={onExpired}
            onSend={async ([name]) => {
              const set = await createSet(csrfToken, name!).catch(reread);
              update((sets) => [...sets.filter((item) => item.id !== set.id), set]);
              setNotice(`Добавлено: «${set.title}».`);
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

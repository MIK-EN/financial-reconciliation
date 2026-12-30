import { useEffect, useRef, useState } from "react";

import {
  addCard,
  CARD_TEXT_MAX,
  cardErrorMessage,
  type CardSet,
  deleteCard,
  updateCard,
} from "./cardsApi";
import { FieldsForm } from "./FieldsForm";
import { canTakeFocus } from "./focus";
import { ItemRow } from "./ItemRow";

const FIELDS = [
  { label: "Слово", max: CARD_TEXT_MAX, empty: "Введите слово." },
  { label: "Перевод", max: CARD_TEXT_MAX, empty: "Введите перевод." },
];

/** The cards of an opened set. */
export function CardList({
  set,
  csrfToken,
  onExpired,
  onStart,
  onChanged,
  onRemoved,
  onFailed,
  onGone,
}: {
  set: CardSet;
  csrfToken: string;
  onExpired: () => void;
  onStart: () => void;
  onChanged: (set: CardSet, notice: string) => void;
  /** A card is no longer in the set. */
  onRemoved: (cardId: string, notice: string) => void;
  onFailed: (caught: unknown) => never;
  /** The set itself no longer exists. */
  onGone: () => void;
}) {
  const group = useRef<HTMLDivElement>(null);
  const [removals, setRemovals] = useState(0);

  // The row of the deleted card is gone with its focus.
  useEffect(() => {
    if (removals > 0 && canTakeFocus(null)) group.current?.focus();
  }, [removals]);

  function removed(id: string, message: string) {
    onRemoved(id, message);
    setRemovals((count) => count + 1);
  }

  return (
    <div ref={group} className="stack-12 mentor-cards" role="group" aria-label={set.title} tabIndex={-1}>
      {set.cards.length === 0 ? (
        <p className="body-6 muted">Пока нет карточек.</p>
      ) : (
        <ul className="mentor-list" aria-label={`Карточки блока ${set.title}`}>
          {set.cards.map((card) => {
            const gone = (code?: string) =>
              code === "card_set_not_found" ? onGone() : removed(card.id, "Этой карточки уже нет в блоке.");
            return (
              <ItemRow
                key={card.id}
                name={card.front}
                onStart={onStart}
                onExpired={onExpired}
                onGone={gone}
                onDelete={async () => {
                  await deleteCard(csrfToken, set.id, card.id);
                  removed(card.id, `Удалено: «${card.front}».`);
                }}
                view={
                  <div className="mentor-name">
                    <p className="title-4">{card.front}</p>
                    <p className="body-6 muted">{card.back}</p>
                  </div>
                }
                edit={(close) => (
                  <FieldsForm
                    fields={FIELDS}
                    initial={[card.front, card.back]}
                    describe={cardErrorMessage}
                    onCancel={close}
                    onGone={gone}
                    onExpired={onExpired}
                    onSend={async ([front, back], opened) => {
                      const changes = {
                        ...(front === opened[0] ? {} : { front }),
                        ...(back === opened[1] ? {} : { back }),
                      };
                      if (Object.keys(changes).length > 0) {
                        const next = await updateCard(csrfToken, set.id, card.id, changes);
                        onChanged(next, `Сохранено: «${front}».`);
                      }
                      close();
                    }}
                  />
                )}
              />
            );
          })}
        </ul>
      )}
      <FieldsForm
        fields={FIELDS}
        addLabel="Добавить карточку"
        describe={cardErrorMessage}
        onStart={onStart}
        onExpired={onExpired}
        onGone={onGone}
        onSend={async ([front, back]) => {
          onChanged(await addCard(csrfToken, set.id, front!, back!).catch(onFailed), `Добавлено: «${front}».`);
        }}
      />
    </div>
  );
}

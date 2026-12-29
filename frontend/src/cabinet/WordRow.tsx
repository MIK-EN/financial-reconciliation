import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import { deleteWord, isUnauthorized, updateTranslation, type BankWord } from "../reader/api";
import { alreadyGone } from "./states";
import { WordLine } from "./WordLine";
import { wordMeta } from "./wordMeta";

export function WordRow({
  word,
  csrfToken,
  articleGone,
  onSaved,
  onDeleted,
  onGone,
  onExpired,
}: {
  word: BankWord;
  csrfToken: string;
  /** The article this word was met in was deleted on this page. */
  articleGone: boolean;
  onSaved: (translation: string) => void;
  onDeleted: () => void;
  /** The word was already deleted elsewhere (404 on a save). */
  onGone: () => void;
  onExpired: () => void;
}) {
  const [mode, setMode] = useState<"view" | "edit" | "delete">("view");
  const [draft, setDraft] = useState(word.translation);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const editRef = useRef<HTMLButtonElement>(null);
  const deleteRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const back = useRef<"edit" | "delete" | null>(null);

  useEffect(() => {
    if (mode === "edit") inputRef.current?.select();
    // The asking row replaces the button that was pressed: the safe answer takes the focus.
    else if (mode === "delete") cancelRef.current?.focus();
    else if (back.current !== null) {
      (back.current === "edit" ? editRef : deleteRef).current?.focus();
      back.current = null;
    }
  }, [mode]);

  function close(from: "edit" | "delete") {
    back.current = from;
    setFailed(false);
    setMode("view");
  }

  async function run(action: () => Promise<void>, done: () => void) {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await action();
      done();
    } catch (caught) {
      if (isUnauthorized(caught)) onExpired();
      else if (alreadyGone(caught)) (mode === "delete" ? onDeleted : onGone)();
      else setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  function save() {
    const translation = draft.trim();
    if (translation === "") return setFailed(true);
    if (translation === word.translation) return close("edit");
    void run(
      async () => {
        await updateTranslation(csrfToken, word.id, translation);
      },
      () => {
        onSaved(translation);
        close("edit");
      },
    );
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") {
      event.preventDefault();
      save();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setDraft(word.translation);
      close("edit");
    }
  }

  if (mode === "delete") {
    return (
      <li className="cabinet-row">
        <div className="cabinet-main" role="group" aria-label={`Удалить слово ${word.lemma}`}>
        <p className="body-3">Удалить слово «{word.lemma}» из банка?</p>
        <div className="cabinet-actions">
          <button
            type="button"
            className="btn btn-primary btn-sm button-sm"
            aria-disabled={busy}
            onClick={() => void run(() => deleteWord(csrfToken, word.id), onDeleted)}
          >
            Удалить
          </button>
          <button
            ref={cancelRef}
            type="button"
            className="btn btn-secondary btn-sm button-sm"
            onClick={() => close("delete")}
          >
            Отмена
          </button>
        </div>
        {failed && (
          <p role="alert" className="field-error body-6">
            Не удалось удалить. Попробуйте ещё раз.
          </p>
        )}
        </div>
      </li>
    );
  }

  return (
    <WordLine
      lemma={word.lemma}
      translation={word.translation}
      meta={wordMeta(word, articleGone)}
      sentence={word.sentence}
      editor={
        mode === "edit" ? (
          <>
            <div className="cabinet-edit">
              <input
                ref={inputRef}
                className="input"
                lang="ru"
                aria-label={`Перевод слова ${word.lemma}`}
                aria-invalid={failed}
                maxLength={200}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={onKeyDown}
              />
              <button
                type="button"
                className="btn btn-primary btn-sm button-sm"
                aria-disabled={busy}
                onClick={save}
              >
                Сохранить
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm button-sm"
                onClick={() => {
                  setDraft(word.translation);
                  close("edit");
                }}
              >
                Отмена
              </button>
            </div>
            {failed && (
              <p role="alert" className="field-error body-6">
                {draft.trim() === "" ? "Перевод не может быть пустым." : "Не сохранилось. Попробуйте ещё раз."}
              </p>
            )}
          </>
        ) : undefined
      }
      actions={
        mode === "view" ? (
          <div className="cabinet-actions">
            <button
              ref={editRef}
              type="button"
              className="btn btn-ghost btn-sm button-sm"
              aria-label={`Изменить перевод: ${word.lemma}`}
              onClick={() => {
                setDraft(word.translation);
                setMode("edit");
              }}
            >
              Изменить
            </button>
            <button
              ref={deleteRef}
              type="button"
              className="btn btn-ghost btn-sm button-sm"
              aria-label={`Удалить слово ${word.lemma}`}
              onClick={() => setMode("delete")}
            >
              Удалить
            </button>
          </div>
        ) : undefined
      }
    />
  );
}

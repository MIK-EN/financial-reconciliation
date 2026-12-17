import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import { ApiRequestError } from "../api";
import {
  deleteDocument,
  deleteWord,
  fetchDocuments,
  fetchWords,
  isAbort,
  isUnauthorized,
  updateTranslation,
  type BankWord,
  type DocumentItem,
} from "./api";
import { wordsCount } from "./cards";
import "./cabinet.css";

type Load<T> = { status: "loading" } | { status: "error" } | { status: "ready"; data: T };

/** One read of a list: loading, failed (with a retry) or ready; `edit` changes the loaded copy in memory. */
function useList<T>(read: (signal: AbortSignal) => Promise<T>, version = 0) {
  const [load, setLoad] = useState<Load<T>>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const readRef = useRef(read);
  readRef.current = read;
  useEffect(() => {
    const controller = new AbortController();
    setLoad({ status: "loading" });
    readRef
      .current(controller.signal)
      .then((data) => setLoad({ status: "ready", data }))
      .catch((caught: unknown) => {
        if (isAbort(caught)) return;
        // An ended session is noticed by the statistics request of the same page: no second logout here.
        setLoad({ status: "error" });
      });
    return () => controller.abort();
  }, [attempt, version]);
  return {
    load,
    retry: () => setAttempt((count) => count + 1),
    edit: (change: (data: T) => T) =>
      setLoad((current) => (current.status === "ready" ? { status: "ready", data: change(current.data) } : current)),
  };
}

function Skeleton({ rows }: { rows: number }) {
  return (
    <div className="cabinet-rows" aria-hidden="true">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="skeleton cabinet-skeleton" />
      ))}
    </div>
  );
}

function LoadError({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <div role="alert" className="cabinet-error">
      <p>Не удалось загрузить {what}.</p>
      <button type="button" className="btn btn-secondary btn-sm button-sm" onClick={onRetry}>
        Ещё раз
      </button>
    </div>
  );
}

/** The failure of a delete or a save: a 404 means the thing is already gone, which is what was asked. */
function alreadyGone(caught: unknown): boolean {
  return caught instanceof ApiRequestError && caught.status === 404;
}

const dateFormat = new Intl.DateTimeFormat("ru", { day: "numeric", month: "short", year: "numeric" });

function dueLabel(dueAt: string): string {
  const days = Math.ceil((new Date(dueAt).getTime() - Date.now()) / 86_400_000);
  if (days <= 0) return "повторить сегодня";
  return days === 1 ? "повтор завтра" : `повтор через ${days} дн`;
}

function host(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

/** `version` changes when a word was deleted elsewhere on the page: the count is read again. */
function Today({ onReview, version }: { onReview: () => void; version: number }) {
  const { load, retry } = useList((signal) => fetchWords({ due: true }, signal), version);
  return (
    <section className="cabinet-section" aria-labelledby="cabinet-today">
      <h2 id="cabinet-today" className="heading-6">
        На сегодня
      </h2>
      {load.status === "loading" && <Skeleton rows={1} />}
      {load.status === "error" && <LoadError what="повторения" onRetry={retry} />}
      {load.status === "ready" &&
        (load.data.length > 0 ? (
          <p className="cabinet-today">
            <span className="body-3">К повторению: {wordsCount(load.data.length)}</span>
            <button type="button" className="btn btn-primary btn-sm button-sm" onClick={onReview}>
              Повторить
            </button>
          </p>
        ) : (
          <p className="body-6 muted">На сегодня всё.</p>
        ))}
    </section>
  );
}

const PAGE = 20;

function WordRow({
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
    <li className="cabinet-row">
      <div className="cabinet-main">
        <p className="cabinet-lemma" lang="en">
          {word.lemma}
        </p>
        {mode === "edit" ? (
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
        ) : (
          <p className="body-3" lang="ru">
            {word.translation}
          </p>
        )}
        {failed && (
          <p role="alert" className="field-error body-6">
            {draft.trim() === "" ? "Перевод не может быть пустым." : "Не сохранилось. Попробуйте ещё раз."}
          </p>
        )}
        <p className="body-6 muted">
          {articleGone ? "Статья удалена" : (word.document_title ?? "Статья удалена")} · {dueLabel(word.due_at)}
        </p>
        {word.sentence !== null && (
          <p className="body-6 muted cabinet-sentence" lang="en">
            {word.sentence}
          </p>
        )}
      </div>
      {mode === "view" && (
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
      )}
    </li>
  );
}

function Words({
  csrfToken,
  goneDocuments,
  onWordRemoved,
  onExpired,
}: {
  csrfToken: string;
  goneDocuments: ReadonlySet<string>;
  onWordRemoved: () => void;
  onExpired: () => void;
}) {
  const { load, retry, edit } = useList((signal) => fetchWords({}, signal));
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(PAGE);
  const [notice, setNotice] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const needle = query.trim().toLowerCase();
  const all = load.status === "ready" ? load.data : [];
  const found = needle === "" ? all : all.filter((word) =>
    [word.lemma, word.translation, word.sentence ?? "", word.document_title ?? ""].some((text) =>
      text.toLowerCase().includes(needle),
    ),
  );
  return (
    <section className="cabinet-section" aria-labelledby="cabinet-words">
      <h2 id="cabinet-words" ref={headingRef} tabIndex={-1} className="heading-6 cabinet-heading">
        Мои слова{load.status === "ready" && all.length > 0 ? ` · ${all.length}` : ""}
      </h2>
      {notice !== null && (
        <p role="status" className="message message-warning body-6">
          {notice}
        </p>
      )}
      {load.status === "loading" && <Skeleton rows={3} />}
      {load.status === "error" && <LoadError what="слова" onRetry={retry} />}
      {load.status === "ready" && all.length === 0 && (
        <p className="body-3 muted">Сохраняйте слова в читалке: нажмите на слово в тексте статьи.</p>
      )}
      {load.status === "ready" && all.length > 0 && (
        <>
          <div className="field">
            <label className="caption-3 muted" htmlFor="cabinet-search">
              Поиск по словам
            </label>
            <input
              id="cabinet-search"
              type="search"
              className="input"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setShown(PAGE);
              }}
            />
          </div>
          {found.length === 0 ? (
            <p role="status" className="body-3 muted">
              Ничего не найдено.
            </p>
          ) : (
            <ul className="cabinet-rows">
              {found.slice(0, shown).map((word) => (
                <WordRow
                  key={word.id}
                  word={word}
                  csrfToken={csrfToken}
                  onExpired={onExpired}
                  articleGone={word.document_id !== null && goneDocuments.has(word.document_id)}
                  onSaved={(translation) =>
                    edit((words) => words.map((known) => (known.id === word.id ? { ...known, translation } : known)))
                  }
                  onDeleted={() => {
                    setNotice(null);
                    edit((words) => words.filter((known) => known.id !== word.id));
                    onWordRemoved();
                    headingRef.current?.focus();
                  }}
                  onGone={() => {
                    setNotice(`Слово «${word.lemma}» уже удалено.`);
                    edit((words) => words.filter((known) => known.id !== word.id));
                    onWordRemoved();
                    headingRef.current?.focus();
                  }}
                />
              ))}
            </ul>
          )}
          {found.length > shown && (
            <button
              type="button"
              className="btn btn-secondary btn-sm button-sm"
              onClick={() => setShown(shown + PAGE)}
            >
              Показать ещё · {found.length - shown}
            </button>
          )}
        </>
      )}
    </section>
  );
}

function ArticleRow({
  doc,
  csrfToken,
  onOpen,
  onDeleted,
  onExpired,
}: {
  doc: DocumentItem;
  csrfToken: string;
  onOpen: () => void;
  onDeleted: () => void;
  onExpired: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const deleteRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const restore = useRef(false);

  useEffect(() => {
    if (confirm) cancelRef.current?.focus();
    else if (restore.current) {
      restore.current = false;
      deleteRef.current?.focus();
    }
  }, [confirm]);

  async function remove() {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await deleteDocument(csrfToken, doc.id);
      onDeleted();
    } catch (caught) {
      if (isUnauthorized(caught)) onExpired();
      else if (alreadyGone(caught)) onDeleted();
      else setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  if (confirm) {
    return (
      <li className="cabinet-row">
        <div className="cabinet-main" role="group" aria-label={`Удалить статью ${doc.title}`}>
        <p className="body-3">Удалить статью «{doc.title}»? Слова останутся в банке.</p>
        <div className="cabinet-actions">
          <button
            type="button"
            className="btn btn-primary btn-sm button-sm"
            aria-disabled={busy}
            onClick={() => void remove()}
          >
            Удалить статью
          </button>
          <button
            ref={cancelRef}
            type="button"
            className="btn btn-secondary btn-sm button-sm"
            onClick={() => {
              restore.current = true;
              setFailed(false);
              setConfirm(false);
            }}
          >
            Отмена
          </button>
        </div>
        {failed && (
          <p role="alert" className="field-error body-6">
            Не удалось удалить статью. Попробуйте ещё раз.
          </p>
        )}
        </div>
      </li>
    );
  }
  return (
    <li className="cabinet-row">
      <div className="cabinet-main">
        <button type="button" className="cabinet-open title-4" lang="en" onClick={onOpen}>
          {doc.title === "" ? "Без названия" : doc.title}
        </button>
        <p className="body-6 muted">
          {doc.source_url === null ? "Вставленный текст" : host(doc.source_url)} · {wordsCount(doc.word_count)} ·{" "}
          {dateFormat.format(new Date(doc.created_at))}
        </p>
      </div>
      <div className="cabinet-actions">
        <button
          ref={deleteRef}
          type="button"
          className="btn btn-ghost btn-sm button-sm"
          aria-label={`Удалить статью ${doc.title}`}
          onClick={() => setConfirm(true)}
        >
          Удалить
        </button>
      </div>
    </li>
  );
}

function Articles({
  csrfToken,
  onHome,
  onOpen,
  onRemoved,
  onExpired,
}: {
  csrfToken: string;
  onHome: () => void;
  onOpen: (id: string) => void;
  onRemoved: (id: string) => void;
  onExpired: () => void;
}) {
  const { load, retry, edit } = useList(fetchDocuments);
  const headingRef = useRef<HTMLHeadingElement>(null);
  return (
    <section className="cabinet-section" aria-labelledby="cabinet-articles">
      <h2 id="cabinet-articles" ref={headingRef} tabIndex={-1} className="heading-6 cabinet-heading">
        Мои статьи
      </h2>
      {load.status === "loading" && <Skeleton rows={2} />}
      {load.status === "error" && <LoadError what="статьи" onRetry={retry} />}
      {load.status === "ready" && load.data.length === 0 && (
        <p className="body-3">
          <a
            className="account-link"
            href="/"
            onClick={(event) => {
              event.preventDefault();
              onHome();
            }}
          >
            Откройте первую статью →
          </a>
        </p>
      )}
      {load.status === "ready" && load.data.length > 0 && (
        <ul className="cabinet-rows">
          {load.data.map((doc) => (
            <ArticleRow
              key={doc.id}
              doc={doc}
              csrfToken={csrfToken}
              onOpen={() => onOpen(doc.id)}
              onExpired={onExpired}
              onDeleted={() => {
                edit((docs) => docs.filter((known) => known.id !== doc.id));
                onRemoved(doc.id);
                headingRef.current?.focus();
              }}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

/** DR23: the top of the cabinet: today's review, the personal words, the articles (rows, not cards). */
export function CabinetBank({
  csrfToken,
  onHome,
  onReview,
  onOpenArticle,
  onExpired,
}: {
  csrfToken: string;
  onHome: () => void;
  onReview: () => void;
  onOpenArticle: (id: string) => void;
  onExpired: () => void;
}) {
  const [version, setVersion] = useState(0);
  const [goneDocuments, setGoneDocuments] = useState<ReadonlySet<string>>(new Set());
  return (
    <>
      <Today onReview={onReview} version={version} />
      <Words
        csrfToken={csrfToken}
        goneDocuments={goneDocuments}
        onWordRemoved={() => setVersion((count) => count + 1)}
        onExpired={onExpired}
      />
      <Articles
        csrfToken={csrfToken}
        onHome={onHome}
        onOpen={onOpenArticle}
        onRemoved={(id) => setGoneDocuments((known) => new Set(known).add(id))}
        onExpired={onExpired}
      />
    </>
  );
}

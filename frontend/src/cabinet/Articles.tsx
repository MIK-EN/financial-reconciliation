import { useEffect, useRef, useState } from "react";

import { deleteDocument, isUnauthorized, type DocumentItem } from "../reader/api";
import { wordsCount } from "../reader/cards";
import { ArticleLine } from "./ArticleLine";
import { SectionHead } from "./SectionHead";
import { alreadyGone, LoadError, Skeleton } from "./states";
import type { List } from "./useList";

/** The server lists the newest first. */
const RECENT = 3;

const dateFormat = new Intl.DateTimeFormat("ru", { day: "numeric", month: "short", year: "numeric" });

function host(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

const articleMeta = (doc: DocumentItem) =>
  `${doc.source_url === null ? "Вставленный текст" : host(doc.source_url)} · ${wordsCount(doc.word_count)} · ${dateFormat.format(new Date(doc.created_at))}`;

function OpenTitle({ doc, onOpen }: { doc: DocumentItem; onOpen: () => void }) {
  return (
    <button type="button" className="cabinet-open title-4" lang="en" onClick={onOpen}>
      {doc.title === "" ? "Без названия" : doc.title}
    </button>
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
    <ArticleLine
      title={<OpenTitle doc={doc} onOpen={onOpen} />}
      meta={articleMeta(doc)}
      actions={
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
      }
    />
  );
}

export function Articles({
  list,
  csrfToken,
  onHome,
  onOpen,
  onRemoved,
  onExpired,
}: {
  list: List<DocumentItem>;
  csrfToken: string;
  onHome: () => void;
  onOpen: (id: string) => void;
  onRemoved: (id: string) => void;
  onExpired: () => void;
}) {
  const { load, retry, edit } = list;
  const [expanded, setExpanded] = useState(false);
  // Kept mounted once opened, as the words are: an open confirmation or its error survives folding.
  const [opened, setOpened] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  return (
    <section className="cabinet-section" aria-labelledby="cabinet-articles">
      <SectionHead
        id="cabinet-articles"
        headingRef={headingRef}
        title="Мои статьи"
        expanded={expanded}
        onToggle={
          load.status === "ready" && load.data.length > 0
            ? () => {
                setExpanded(!expanded);
                setOpened(true);
              }
            : undefined
        }
      />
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
      {!expanded && load.status === "ready" && load.data.length > 0 && (
        <ul className="cabinet-rows">
          {load.data.slice(0, RECENT).map((doc) => (
            <ArticleLine
              key={doc.id}
              title={<OpenTitle doc={doc} onOpen={() => onOpen(doc.id)} />}
              meta={articleMeta(doc)}
            />
          ))}
        </ul>
      )}
      {opened && load.status === "ready" && load.data.length > 0 && (
        <ul className="cabinet-rows" hidden={!expanded}>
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

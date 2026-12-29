import { useRef, useState } from "react";

import type { BankWord } from "../reader/api";
import { recentWords } from "./recentWords";
import { SectionHead } from "./SectionHead";
import { LoadError, Skeleton } from "./states";
import type { List } from "./useList";
import { WordLine } from "./WordLine";
import { wordMeta } from "./wordMeta";
import { WordRow } from "./WordRow";

const PAGE = 20;
const RECENT = 5;

export function Words({
  list,
  csrfToken,
  goneDocuments,
  onWordRemoved,
  onExpired,
}: {
  list: List<BankWord>;
  csrfToken: string;
  goneDocuments: ReadonlySet<string>;
  onWordRemoved: () => void;
  onExpired: () => void;
}) {
  const { load, retry, edit } = list;
  const [expanded, setExpanded] = useState(false);
  // The full list stays mounted once opened: folding must not drop a draft, a request or its error.
  const [opened, setOpened] = useState(false);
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
      <SectionHead
        id="cabinet-words"
        headingRef={headingRef}
        title={`Мои слова${all.length > 0 ? ` · ${all.length}` : ""}`}
        expanded={expanded}
        onToggle={
          all.length > 0
            ? () => {
                setExpanded(!expanded);
                setOpened(true);
              }
            : undefined
        }
      />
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
      {!expanded && all.length > 0 && (
        <ul className="cabinet-rows">
          {recentWords(all, RECENT).map((word) => (
            <WordLine
              key={word.id}
              lemma={word.lemma}
              translation={word.translation}
              meta={wordMeta(word, word.document_id !== null && goneDocuments.has(word.document_id))}
            />
          ))}
        </ul>
      )}
      {opened && all.length > 0 && (
        <div className="cabinet-full" hidden={!expanded}>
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
        </div>
      )}
    </section>
  );
}

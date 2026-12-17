import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactElement,
} from "react";

import { findDocument, type DocumentItem, type Extracted, type ReaderToken } from "./api";
import { ArticleEnd } from "./ArticleEnd";
import { useWordBank, type BankLink } from "./bank";
import { savePosition, startParagraph, useServerPosition } from "./position";
import { sentenceAround } from "./sentence";
import { TRANSLATE_QUERY, useTranslator } from "./translate";
import { TranslateBar, TranslationCell, useTranslationQueue, useVisibleTranslation } from "./Translation";
import { POPUP_ID, WordPopup, type OpenWord } from "./WordPopup";
import "./reader.css";

const PHONE_QUERY = "(max-width: 767px)";

function subscribePhone(onChange: () => void): () => void {
  const query = window.matchMedia(PHONE_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function isPhone(): boolean {
  return window.matchMedia(PHONE_QUERY).matches;
}

// The translation column needs 1024 px (DR21); the same threshold is in reader.css.
function subscribeWide(onChange: () => void): () => void {
  const query = window.matchMedia(TRANSLATE_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function isWide(): boolean {
  return window.matchMedia(TRANSLATE_QUERY).matches;
}

/** What the translator is given: the text of a paragraph, code and all, but never a code block. */
function paragraphText(tokens: ReaderToken[]): string | null {
  if (isCodeBlock(tokens)) return null;
  const text = tokens.map((token) => (token.kind === "code" ? inlineSource(token.t) : token.t)).join("");
  return text.trim() === "" ? null : text;
}

/** Words are numbered across the article; paragraphs know where their numbers start. */
interface WordMap {
  words: { paragraph: number; position: number }[];
  starts: number[];
  counts: number[];
}

function isWord(token: ReaderToken): token is ReaderToken & { lemma: string } {
  return token.kind !== "code" && token.lemma !== null;
}

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;

/** The backend sends a code block with its fences (``` or ~~~): only those mark a block (DR14). */
function isCodeBlock(paragraph: ReaderToken[]): boolean {
  const [token] = paragraph;
  return paragraph.length === 1 && token?.kind === "code" && FENCE_OPEN.test(token.t);
}

/** Drops the opening fence line and a matching closing fence; an unclosed block runs to the end. */
function blockSource(text: string): string {
  const lines = text.split("\n");
  const fence = FENCE_OPEN.exec(lines[0] ?? "")?.[1] ?? "```";
  lines.shift();
  const last = lines[lines.length - 1]?.trim() ?? "";
  if (
    lines.length > 0 &&
    last.length >= fence.length &&
    last[0] === fence[0] &&
    last === last[0]?.repeat(last.length)
  ) {
    lines.pop();
  }
  return lines.join("\n");
}

/** Inline code arrives with its backticks; they are markup, not content. */
function inlineSource(text: string): string {
  return text.length > 1 && text.startsWith("`") && text.endsWith("`") ? text.slice(1, -1) : text;
}

function buildWordMap(paragraphs: ReaderToken[][]): WordMap {
  const map: WordMap = { words: [], starts: [], counts: [] };
  paragraphs.forEach((tokens, paragraph) => {
    map.starts.push(map.words.length);
    if (!isCodeBlock(tokens)) {
      tokens.forEach((token, position) => {
        if (isWord(token)) map.words.push({ paragraph, position });
      });
    }
    map.counts.push(map.words.length - (map.starts[paragraph] ?? 0));
  });
  return map;
}

/** The roving tab stop starts where the reading position is, not at the top of the text. */
function startWord(article: Extracted, map: WordMap): number {
  const start = startParagraph(article);
  for (let at = start; at < map.counts.length; at += 1) {
    if ((map.counts[at] ?? 0) > 0) return map.starts[at] ?? 0;
  }
  return 0;
}

const Paragraph = memo(function Paragraph({
  tokens,
  index,
  first,
  active,
  open,
  saved,
}: {
  tokens: ReaderToken[];
  index: number;
  first: number;
  /** Number of the roving-tabindex word, or -1 when it is in another paragraph. */
  active: number;
  /** Number of the word whose popup is open, or -1. */
  open: number;
  /** Lemmas in the personal bank: underlined (DR16). */
  saved: ReadonlySet<string>;
}) {
  if (isCodeBlock(tokens)) {
    return (
      <pre className="reader-code" data-paragraph={index} tabIndex={0} aria-label="Фрагмент кода">
        <code>{blockSource(tokens[0]?.t ?? "")}</code>
      </pre>
    );
  }
  let number = first;
  return (
    <p className="body-7" data-paragraph={index}>
      {tokens.map((token, position) => {
        if (token.kind === "code") return <code key={position}>{inlineSource(token.t)}</code>;
        if (token.lemma === null) return token.t;
        const id = number;
        number += 1;
        return (
          <span
            key={position}
            role="button"
            tabIndex={id === active ? 0 : -1}
            aria-haspopup="dialog"
            aria-expanded={id === open}
            aria-controls={id === open ? POPUP_ID : undefined}
            className={
              (id === open ? "reader-word is-open" : "reader-word") +
              (saved.has(token.lemma) ? " is-saved" : "")
            }
            data-word={id}
            data-lemma={token.lemma}
          >
            {token.t}
          </span>
        );
      })}
    </p>
  );
});

/** First paragraph whose bottom edge is below the top of the screen. */
function currentParagraph(elements: HTMLElement[]): number {
  let low = 0;
  let high = elements.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((elements[middle]?.getBoundingClientRect().bottom ?? 0) > 0) high = middle;
    else low = middle + 1;
  }
  return low;
}

export function Reader({
  article,
  onExit,
  bank,
  dialog,
  onReviewArticle,
}: {
  article: Extracted;
  onExit: () => void;
  /** «Повторить их» at the end of the article: the review of the words saved from it. */
  onReviewArticle: (documentId: string) => void;
  /** The session and the sign-in dialog: the app owns authentication, the reader the saving. */
  bank: BankLink;
  /** The sign-in dialog, rendered beside the reader: the reader is inert while it is open. */
  dialog: ReactElement | null;
}) {
  const articleRef = useRef<HTMLElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [percent, setPercent] = useState(0);
  const wordMap = useMemo(() => buildWordMap(article.paragraphs), [article]);
  const [active, setActive] = useState(() => startWord(article, wordMap));
  const [open, setOpen] = useState<OpenWord | null>(null);
  const openElement = useRef<HTMLElement | null>(null);
  const phone = useSyncExternalStore(subscribePhone, isPhone, () => false);
  const wide = useSyncExternalStore(subscribeWide, isWide, () => false);
  const translate = useTranslator(wide);
  const texts = useMemo(() => article.paragraphs.map(paragraphText), [article]);
  const translated = translate.phase === "active";
  const queue = useTranslationQueue(translate.translator, texts, translated);
  const retry = useCallback((at: number) => queue?.retry(at), [queue]);
  useVisibleTranslation(articleRef, translated ? queue : null);
  const { saved, statuses, save, documentId } = useWordBank(article, bank);
  // A text read again that is already in the bank: its saved copy is found by the hash (DR5).
  const [found, setFound] = useState<DocumentItem | null>(null);
  useEffect(() => {
    setFound(null);
    if (bank.csrfToken === null || article.documentId !== undefined) return;
    const controller = new AbortController();
    findDocument(article.text_sha256, controller.signal)
      .then(setFound)
      .catch(() => undefined); // The position is a convenience: no message.
    return () => controller.abort();
  }, [bank.csrfToken, article]);
  const pushPosition = useServerPosition(bank.csrfToken, documentId ?? found?.id ?? null);

  // The server remembers further than this browser: continue there unless the reader already moved.
  useEffect(() => {
    const root = articleRef.current;
    if (found === null || root === null || found.last_paragraph >= article.paragraphs.length) return;
    const here = currentParagraph(Array.from(root.querySelectorAll<HTMLElement>("[data-paragraph]")));
    // The reader who already went further than the server's position is left where they are.
    if (found.last_paragraph <= Math.max(startParagraph(article), here)) return;
    root
      ?.querySelector<HTMLElement>(`[data-paragraph="${found.last_paragraph}"]`)
      ?.scrollIntoView({ block: "start" });
  }, [found, article]);

  useEffect(() => {
    setActive(startWord(article, wordMap));
    setOpen(null);
  }, [article, wordMap]);

  const closePopup = useCallback((restoreFocus: boolean) => {
    const element = openElement.current;
    openElement.current = null;
    setOpen(null);
    if (restoreFocus) element?.focus();
  }, []);

  function wordElement(number: number): HTMLElement | null {
    return articleRef.current?.querySelector<HTMLElement>(`[data-word="${number}"]`) ?? null;
  }

  function openWord(element: HTMLElement) {
    const number = Number(element.dataset.word);
    const place = wordMap.words[number];
    const tokens = place === undefined ? undefined : article.paragraphs[place.paragraph];
    const token = place === undefined ? undefined : tokens?.[place.position];
    if (place === undefined || tokens === undefined || token === undefined || token.lemma === null) {
      return;
    }
    setActive(number);
    if (open?.index === number) {
      closePopup(false);
      return;
    }
    openElement.current = element;
    setOpen({
      index: number,
      text: token.t,
      lemma: token.lemma,
      sentence: sentenceAround(tokens, place.position),
      element,
    });
  }

  function onWordClick(target: EventTarget) {
    const element = (target as Element).closest<HTMLElement>("[data-word]");
    if (element === null) return;
    // Selecting text with the mouse must not open a popup.
    const selection = window.getSelection();
    if (selection !== null && !selection.isCollapsed && selection.toString().trim() !== "") return;
    openWord(element);
  }

  function onWordKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const element = (event.target as Element).closest<HTMLElement>("[data-word]");
    if (element === null) return;
    const number = Number(element.dataset.word);
    const paragraph = wordMap.words[number]?.paragraph ?? 0;
    let next: number | undefined;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openWord(element);
      return;
    }
    if (event.key === "ArrowRight") next = number + 1;
    else if (event.key === "ArrowLeft") next = number - 1;
    else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const step = event.key === "ArrowDown" ? 1 : -1;
      for (let at = paragraph + step; at >= 0 && at < wordMap.counts.length; at += step) {
        if ((wordMap.counts[at] ?? 0) > 0) {
          next = wordMap.starts[at];
          break;
        }
      }
    } else return;
    const target = next === undefined ? null : wordElement(next);
    // Nowhere to go: leave the key to the browser (the page can still scroll to the footer).
    if (target === null) return;
    event.preventDefault();
    if (open !== null) closePopup(false);
    target.focus();
  }

  useLayoutEffect(() => {
    const start = startParagraph(article);
    const target = articleRef.current?.querySelector<HTMLElement>(`[data-paragraph="${start}"]`);
    if (target === null || target === undefined || start === 0) window.scrollTo(0, 0);
    else target.scrollIntoView({ block: "start" });
  }, [article]);

  useEffect(() => {
    titleRef.current?.focus({ preventScroll: true });
  }, [article]);

  // The paragraph at the top of the screen and where it was: translations that land above it
  // (rows grow) must not push the text the person is reading (the grid turns native anchoring off).
  const place = useRef<{ element: HTMLElement; top: number; scrollY: number } | null>(null);
  const rememberPlace = useCallback((elements: HTMLElement[]) => {
    const element = elements[currentParagraph(elements)];
    place.current =
      element === undefined || window.scrollY < 1
        ? null
        : { element, top: element.getBoundingClientRect().top, scrollY: window.scrollY };
  }, []);
  useLayoutEffect(() => {
    const was = place.current;
    if (was === null || !was.element.isConnected) return;
    const expected = was.top - (window.scrollY - was.scrollY);
    const delta = was.element.getBoundingClientRect().top - expected;
    if (Math.abs(delta) < 1) return;
    window.scrollBy(0, delta);
    place.current = { ...was, top: was.element.getBoundingClientRect().top, scrollY: window.scrollY };
  });

  useEffect(() => {
    let frame = 0;
    let scrolled = false;
    function update() {
      frame = 0;
      const root = articleRef.current;
      if (root === null) return;
      const elements = Array.from(root.querySelectorAll<HTMLElement>("[data-paragraph]"));
      if (elements.length === 0) return;
      rememberPlace(elements);
      const range = document.documentElement.scrollHeight - window.innerHeight;
      // A text that fits on the screen is already fully read.
      setPercent(range <= 0 ? 100 : Math.min(100, Math.round((window.scrollY / range) * 100)));
      // The position is written only after a real scroll, never on mount.
      if (scrolled) {
        const paragraph = currentParagraph(elements);
        savePosition(article.text_sha256, paragraph);
        pushPosition(paragraph);
      }
    }
    function schedule() {
      if (frame === 0) frame = window.requestAnimationFrame(update);
    }
    function onScroll() {
      scrolled = true;
      schedule();
    }
    window.addEventListener("scroll", onScroll, { passive: true });
    schedule();
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (frame !== 0) window.cancelAnimationFrame(frame);
    };
  }, [article, pushPosition, rememberPlace]);

  return (
    <>
      <div className="reader" inert={dialog !== null}>
        <div
          className="reader-progress"
          role="progressbar"
          aria-label="Прогресс чтения"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
        >
          <div className="reader-progress-fill" style={{ transform: `scaleX(${percent / 100})` }} />
        </div>
        <header className="reader-header">
          <a
            className="brand title-4"
            href="/"
            onClick={(event) => {
              event.preventDefault();
              onExit();
            }}
          >
            <span className="brand-mark" aria-hidden="true">
              En
            </span>
            English for Developers
          </a>
          <button type="button" className="btn btn-ghost btn-sm button-sm" onClick={onExit}>
            На главную
          </button>
        </header>
        <main className={translated ? "reader-main is-translated" : "reader-main"}>
          {article.truncated ? (
            <p className="message message-warning body-6" role="status">
              Текст длинный: показана первая часть.
            </p>
          ) : null}
          <article ref={articleRef} className="reader-text">
            <h1 ref={titleRef} tabIndex={-1} className="heading-4">
              {article.title}
            </h1>
            {article.source_url === null ? null : (
              <p className="body-6 muted reader-source">{article.source_url}</p>
            )}
            <TranslateBar control={translate} />
            <div
              lang="en"
              className={translated ? "reader-body is-translated" : "reader-body"}
              onClick={(event) => onWordClick(event.target)}
              onKeyDown={onWordKeyDown}
              onFocus={(event) => {
                const element = (event.target as Element).closest<HTMLElement>("[data-word]");
                if (element !== null) setActive(Number(element.dataset.word));
              }}
            >
              {article.paragraphs.map((tokens, index) => {
                const first = wordMap.starts[index] ?? 0;
                const count = wordMap.counts[index] ?? 0;
                const local = (number: number) => (number >= first && number < first + count ? number : -1);
                return (
                  <Fragment key={index}>
                    <Paragraph
                      tokens={tokens}
                      index={index}
                      first={first}
                      active={local(active)}
                      open={local(open?.index ?? -1)}
                      saved={saved}
                    />
                    {translated ? (
                      <TranslationCell
                        index={index}
                        code={texts[index] === null}
                        result={queue?.get(index)}
                        onRetry={retry}
                      />
                    ) : null}
                  </Fragment>
                );
              })}
            </div>
          </article>
          <ArticleEnd
            csrfToken={bank.csrfToken}
            sha={article.text_sha256}
            knownId={documentId}
            saved={Object.values(statuses).filter((status) => status === "saved").length}
            onReview={onReviewArticle}
          />
          <footer className="reader-footer body-6 muted">Словарь: Wiktionary, CC BY-SA 4.0</footer>
        </main>
        {open === null ? null : (
          <WordPopup
            key={open.index}
            word={open}
            sheet={phone}
            onClose={closePopup}
            save={{
              member: bank.csrfToken !== null,
              status: statuses[open.lemma] ?? "idle",
              inBank: saved.has(open.lemma),
              onSave: (translation) =>
                save({ lemma: open.lemma, translation, sentence: open.sentence }),
            }}
          />
        )}
      </div>
    {dialog}
    </>
  );
}

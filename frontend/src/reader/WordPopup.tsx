import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";

import { isAbort } from "./api";
import type { SaveStatus } from "./bank";
import { cachedMeanings, fetchMeanings, type Meaning } from "./dictionary";
import "./popup.css";

export interface OpenWord {
  index: number;
  text: string;
  lemma: string;
  sentence: string;
  element: HTMLElement;
}

/** What the popup needs to save the word: the reader owns the requests (it knows the article). */
export interface SaveControl {
  member: boolean;
  status: SaveStatus;
  inBank: boolean;
  onSave: (translation: string) => void;
}

type Lookup =
  | { status: "loading" }
  | { status: "ready"; meanings: Meaning[] }
  | { status: "error" };

const SOURCE_LABEL: Record<Meaning["source"], string> = {
  glossary: "IT",
  wiktionary: "Викисловарь",
};

export const POPUP_ID = "word-popup";
const CONTENT_ID = "word-popup-content";
const POPUP_WIDTH = 360;
const GAP = 8;
/** Below this much room under the word the popup opens above it. */
const ROOM_BELOW = 280;

function initialLookup(lemma: string): Lookup {
  const meanings = cachedMeanings(lemma);
  return meanings === undefined ? { status: "loading" } : { status: "ready", meanings };
}

function placement(word: HTMLElement, popup: HTMLElement): CSSProperties {
  const parent = (popup.offsetParent ?? document.documentElement).getBoundingClientRect();
  const rect = word.getBoundingClientRect();
  const left = Math.min(
    Math.max(rect.left - parent.left, GAP),
    Math.max(parent.width - POPUP_WIDTH - GAP, GAP),
  );
  const below = window.innerHeight - rect.bottom;
  if (below < ROOM_BELOW && rect.top > below) {
    return { left, bottom: parent.bottom - rect.top + GAP };
  }
  return { left, top: rect.bottom - parent.top + GAP };
}

export function WordPopup({
  word,
  sheet,
  onClose,
  save,
}: {
  word: OpenWord;
  sheet: boolean;
  onClose: (restoreFocus: boolean) => void;
  save: SaveControl;
}) {
  const popupRef = useRef<HTMLDivElement>(null);
  const [lookup, setLookup] = useState<Lookup>(() => initialLookup(word.lemma));
  const [attempt, setAttempt] = useState(0);
  const [custom, setCustom] = useState("");
  const [chosen, setChosen] = useState(0);
  const [edited, setEdited] = useState<string | null>(null);
  const [style, setStyle] = useState<CSSProperties>({});
  const [inset, setInset] = useState(0);

  useEffect(() => {
    const known = cachedMeanings(word.lemma);
    if (known !== undefined) {
      setLookup({ status: "ready", meanings: known });
      return;
    }
    setLookup({ status: "loading" });
    const controller = new AbortController();
    let live = true;
    fetchMeanings(word.lemma, controller.signal)
      .then((meanings) => {
        if (live) setLookup({ status: "ready", meanings });
      })
      .catch((caught: unknown) => {
        if (live && !isAbort(caught)) setLookup({ status: "error" });
      });
    return () => {
      live = false;
      controller.abort();
    };
  }, [word.lemma, attempt]);

  useEffect(() => {
    popupRef.current?.focus({ preventScroll: true });
  }, []);

  // The save button leaves the page when the word is saved: keep the focus in the dialog.
  useEffect(() => {
    if (document.activeElement === document.body) popupRef.current?.focus({ preventScroll: true });
  }, [save.status, save.inBank]);

  useEffect(() => {
    // Clicks on the sign-in dialog and its backdrop are not the popup's. (Its Escape never
    // arrives here: the dialog takes the key in the capture phase.)
    const isModal = (node: EventTarget) => node instanceof Element && node.hasAttribute("data-modal-backdrop");
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") onClose(true);
    }
    // A click, not a pointerdown: a finger that starts a scroll must not close the sheet.
    // The path is taken at dispatch: a button that React removes on this very click is still inside.
    function onPointer(event: MouseEvent) {
      const path = event.composedPath();
      const target = event.target as Element | null;
      if (target?.closest("[data-word]") || path.includes(popupRef.current as EventTarget) || path.some(isModal)) {
        return;
      }
      onClose(false);
    }
    document.addEventListener("keydown", onKey);
    document.addEventListener("click", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("click", onPointer);
    };
  }, [onClose]);

  useLayoutEffect(() => {
    const popup = popupRef.current;
    if (sheet || popup === null) {
      setStyle({});
      return;
    }
    const place = () => setStyle(placement(word.element, popup));
    place();
    window.addEventListener("resize", place);
    // Rows of the article grow when a translation arrives above the word: the popup follows it.
    const observer = new ResizeObserver(place);
    observer.observe(word.element.closest(".reader-body") ?? document.body);
    return () => {
      window.removeEventListener("resize", place);
      observer.disconnect();
    };
  }, [sheet, word.element]);

  // On a phone the on-screen keyboard shrinks the visual viewport: lift the sheet above it.
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!sheet || viewport === null) return;
    const update = () =>
      setInset(Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop));
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
    };
  }, [sheet]);

  // The sheet covers the lower part of the screen: keep the word above it.
  useEffect(() => {
    const popup = popupRef.current;
    if (!sheet || popup === null) return;
    const frame = window.requestAnimationFrame(() => {
      const overlap = word.element.getBoundingClientRect().bottom - popup.getBoundingClientRect().top;
      if (overlap > -GAP) window.scrollBy({ top: overlap + 2 * GAP });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [sheet, word.element, lookup]);

  /** Tab cycles inside the dialog: it is not a way back into the page behind it. */
  function onDialogKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
    if (event.key !== "Tab") return;
    const popup = popupRef.current;
    if (popup === null) return;
    const items = Array.from(
      popup.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled):not([type='radio']), input[type='radio']:checked"),
    );
    const first = items[0];
    const last = items[items.length - 1];
    const current = document.activeElement;
    if (first === undefined || last === undefined) {
      event.preventDefault();
    } else if (event.shiftKey && (current === first || current === popup)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && current === last) {
      event.preventDefault();
      first.focus();
    }
  }

  const meanings = lookup.status === "ready" ? lookup.meanings : [];
  const picked = meanings[Math.min(chosen, meanings.length - 1)]?.translation;
  const translation = (edited ?? picked ?? custom).trim();
  const inflected = word.lemma !== word.text.toLowerCase();

  return (
    <div
      ref={popupRef}
      id={POPUP_ID}
      role="dialog"
      aria-label={`Перевод слова ${word.text}`}
      aria-describedby={CONTENT_ID}
      tabIndex={-1}
      className={sheet ? "word-popup word-popup-sheet" : "word-popup"}
      style={sheet && inset > 0 ? { bottom: inset } : style}
      onKeyDown={onDialogKeyDown}
    >
      <p className="word-popup-head button-md">
        <span lang="en">{word.text}</span>
        {inflected ? (
          <>
            {" → "}
            <span lang="en">{word.lemma}</span>
          </>
        ) : null}
      </p>

      {lookup.status === "loading" ? (
        <div id={CONTENT_ID} role="status" className="word-popup-loading" aria-busy="true">
          <span className="visually-hidden">Загружаем перевод…</span>
          <div className="skeleton word-popup-skeleton" />
          <div className="skeleton word-popup-skeleton" />
        </div>
      ) : null}

      {lookup.status === "error" ? (
        <p id={CONTENT_ID} role="status" className="body-6">
          Не удалось загрузить ·{" "}
          <button type="button" className="word-popup-link" onClick={() => setAttempt(attempt + 1)}>
            Повторить
          </button>
        </p>
      ) : null}

      {lookup.status === "ready" && meanings.length > 0 ? (
        <ul id={CONTENT_ID} className="word-popup-meanings body-6">
          {meanings.map((meaning, index) => (
            <li key={`${meaning.source}:${meaning.translation}`}>
              {meanings.length > 1 ? (
                <label className="word-popup-choice">
                  <input
                    type="radio"
                    name="word-popup-meaning"
                    checked={index === chosen}
                    onChange={() => {
                      setChosen(index);
                      setEdited(null);
                    }}
                  />
                  <span lang="ru">{meaning.translation}</span>
                </label>
              ) : (
                <span lang="ru">{meaning.translation}</span>
              )}
              <span className="word-popup-source caption-4 muted">{SOURCE_LABEL[meaning.source]}</span>
            </li>
          ))}
        </ul>
      ) : null}

      {lookup.status === "ready" && meanings.length > 0 && !save.inBank && save.status !== "saved" ? (
        edited === null ? (
          <button type="button" className="word-popup-link" onClick={() => setEdited(picked ?? "")}>
            Изменить перевод
          </button>
        ) : (
          <div className="field">
            <label className="caption-4 muted" htmlFor="word-popup-edit">
              Ваш перевод
            </label>
            <input
              id="word-popup-edit"
              autoFocus
              className="input"
              lang="ru"
              maxLength={200}
              value={edited}
              onChange={(event) => setEdited(event.target.value)}
            />
          </div>
        )
      ) : null}

      {lookup.status === "ready" && meanings.length === 0 ? (
        <div className="field">
          <p id={CONTENT_ID} role="status" className="body-6">
            В словаре нет — впишите свой перевод
          </p>
          <label className="caption-4 muted" htmlFor="word-popup-own">
            Ваш перевод
          </label>
          <input
            id="word-popup-own"
            className="input"
            lang="ru"
            maxLength={200}
            value={custom}
            onChange={(event) => setCustom(event.target.value)}
            onFocus={(event) => event.currentTarget.scrollIntoView({ block: "nearest" })}
          />
        </div>
      ) : null}

      {lookup.status === "ready" &&
      !save.inBank &&
      (save.status === "idle" || save.status === "saving") ? (
        <button
          type="button"
          className="btn btn-primary btn-sm button-sm"
          disabled={translation === ""}
          aria-disabled={save.status === "saving" ? true : undefined}
          // aria-disabled, not disabled: the keyboard focus must not drop out of the dialog.
          // A second click is ignored by the bank (one request per lemma at a time).
          onClick={() => save.onSave(translation)}
        >
          {save.member ? "Сохранить" : "Войти и сохранить"}
        </button>
      ) : null}

      {lookup.status === "ready" ? (
        <p className="word-popup-save body-6" aria-live="polite">
          {save.status === "saving" ? "Сохраняем…" : null}
          {save.status === "saved" ? "✓ Сохранено" : null}
          {save.status !== "saved" && save.status !== "saving" && save.inBank ? "✓ В моих словах" : null}
          {save.status === "limit" ? "Сохранено 100 статей. Удалите старую статью." : null}
          {save.status === "error" ? (
            <>
              Не сохранилось ·{" "}
              <button type="button" className="word-popup-link" onClick={() => save.onSave(translation)}>
                Повторить
              </button>
            </>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}

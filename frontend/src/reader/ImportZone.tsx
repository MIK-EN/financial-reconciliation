import { type FormEvent, useEffect, useRef, useState } from "react";

import { WarningCircle } from "../components/Icons";
import {
  type ExtractInput,
  type Extracted,
  extractText,
  importErrorMessage,
  isAbort,
  isTooLarge,
} from "./api";
import { importByUrl } from "./import-job";
import { SAMPLE_TEXT } from "./sample";
import "./import.css";

type Mode = "url" | "text" | "file";
type Phase = "idle" | "loading" | "slow";

const MODES: { mode: Mode; label: string }[] = [
  { mode: "url", label: "Ссылка" },
  { mode: "text", label: "Текст" },
  { mode: "file", label: "Файл" },
];

const SLOW_AFTER_MS = 5_000;
const MAX_FILE_BYTES = 256 * 1024;
const FILE_TOO_LARGE_MESSAGE =
  "Файл больше 256 КБ. Вставьте нужную часть текста на вкладке «Текст».";
const PDF_MESSAGE =
  "PDF пока не поддерживается. Откройте файл, скопируйте текст и вставьте его на вкладке «Текст».";

interface ImportError {
  message: string;
  canPaste: boolean;
}

function readAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });
}

export function ImportZone({ onImported }: { onImported: (article: Extracted) => void }) {
  const [mode, setMode] = useState<Mode>("url");
  const [url, setUrl] = useState("");
  const [text, setText] = useState("");
  const [fileText, setFileText] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [runKind, setRunKind] = useState<ExtractInput["kind"]>("url");
  const [error, setError] = useState<ImportError | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const slowTimerRef = useRef<number | null>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const focusTextRef = useRef(false);
  const submitRef = useRef<HTMLButtonElement>(null);
  const focusSubmitRef = useRef(false);
  const fileReadRef = useRef(0);

  useEffect(() => {
    if (mode === "text" && focusTextRef.current) {
      focusTextRef.current = false;
      textRef.current?.focus();
    }
  }, [mode]);

  useEffect(() => {
    if (phase === "idle" && focusSubmitRef.current) {
      focusSubmitRef.current = false;
      submitRef.current?.focus();
    }
  }, [phase]);

  useEffect(
    () => () => {
      abortRef.current?.abort();
      if (slowTimerRef.current !== null) window.clearTimeout(slowTimerRef.current);
    },
    [],
  );

  const ready =
    mode === "url" ? url.trim() !== "" : mode === "text" ? text.trim() !== "" : fileText !== null;
  const busy = phase !== "idle";

  async function run(input: ExtractInput) {
    const controller = new AbortController();
    abortRef.current = controller;
    setError(null);
    setRunKind(input.kind);
    setPhase("loading");
    slowTimerRef.current = window.setTimeout(() => setPhase("slow"), SLOW_AFTER_MS);
    try {
      const article =
        input.kind === "url"
          ? await importByUrl(input.url, controller.signal)
          : await extractText(input, controller.signal);
      onImported(article);
    } catch (caught) {
      if (isAbort(caught)) return;
      setError({
        message: importErrorMessage(caught),
        canPaste: input.kind === "url" || isTooLarge(caught),
      });
    } finally {
      if (slowTimerRef.current !== null) window.clearTimeout(slowTimerRef.current);
      slowTimerRef.current = null;
      if (abortRef.current === controller) abortRef.current = null;
      setPhase("idle");
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready || busy) return;
    if (mode === "url") {
      // A link typed without a scheme ("docs.python.org/3/") is read as https.
      const trimmed = url.trim();
      void run({ kind: "url", url: /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}` });
    }
    else void run({ kind: "paste", text: mode === "text" ? text : (fileText ?? "") });
  }

  async function chooseFile(file: File | undefined) {
    const attempt = ++fileReadRef.current;
    setError(null);
    setFileText(null);
    if (file === undefined) return;
    const name = file.name.toLowerCase();
    if (name.endsWith(".pdf") || file.type === "application/pdf") {
      setError({ message: PDF_MESSAGE, canPaste: true });
      return;
    }
    if (!name.endsWith(".txt") && !name.endsWith(".md")) {
      setError({ message: "Подходят только файлы .txt и .md.", canPaste: true });
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setError({ message: FILE_TOO_LARGE_MESSAGE, canPaste: true });
      return;
    }
    try {
      const content = await readAsText(file);
      if (attempt === fileReadRef.current) setFileText(content);
    } catch {
      if (attempt === fileReadRef.current) {
        setError({ message: "Не удалось прочитать файл.", canPaste: true });
      }
    }
  }

  function chooseMode(next: Mode) {
    fileReadRef.current += 1; // A read still in flight belongs to the old mode.
    setFileText(null);
    setMode(next);
    setError(null);
  }

  function showPasteField() {
    setError(null);
    if (mode === "text") {
      textRef.current?.focus();
      return;
    }
    focusTextRef.current = true;
    fileReadRef.current += 1;
    setFileText(null);
    setMode("text");
  }

  return (
    <form className="import card" onSubmit={submit} noValidate aria-label="Импорт текста">
      <fieldset className="import-modes" disabled={busy}>
        <legend className="visually-hidden">Источник текста</legend>
        {MODES.map((item) => (
          <label key={item.mode} className="import-mode">
            <input
              type="radio"
              name="import-source"
              className="visually-hidden"
              checked={mode === item.mode}
              onChange={() => chooseMode(item.mode)}
            />
            <span className="button-sm">{item.label}</span>
          </label>
        ))}
      </fieldset>

      {mode === "url" ? (
        <div key="url" className="field">
          <label className="title-4" htmlFor="import-url">
            Адрес страницы
          </label>
          <input
            id="import-url"
            className="input"
            type="url"
            inputMode="url"
            autoComplete="off"
            placeholder="https://docs.example.com/guide"
            value={url}
            disabled={busy}
            onChange={(event) => setUrl(event.target.value)}
          />
        </div>
      ) : mode === "text" ? (
        <div key="text" className="field">
          <label className="title-4" htmlFor="import-text">
            Текст на английском
          </label>
          <textarea
            id="import-text"
            ref={textRef}
            className="input import-textarea"
            rows={6}
            value={text}
            disabled={busy}
            onChange={(event) => setText(event.target.value)}
          />
        </div>
      ) : (
        <div key="file" className="field">
          <label className="title-4" htmlFor="import-file">
            Файл .txt или .md
          </label>
          <input
            id="import-file"
            className="input"
            type="file"
            accept=".txt,.md,text/plain,text/markdown"
            disabled={busy}
            onChange={(event) => void chooseFile(event.target.files?.[0])}
          />
        </div>
      )}

      {error === null ? null : (
        <div className="message message-error body-6" role="alert">
          <WarningCircle />
          <div className="import-error">
            <p>{error.message}</p>
            {error.canPaste ? (
              <button type="button" className="btn btn-secondary btn-sm button-sm" onClick={showPasteField}>
                Вставить текст
              </button>
            ) : null}
          </div>
        </div>
      )}

      <div className={busy ? "import-wait" : "visually-hidden"}>
        <p className="body-6 muted" role="status">
          {phase === "idle"
            ? ""
            : phase === "slow"
              ? "Ещё немного…"
              : runKind === "url"
                ? "Открываем страницу…"
                : "Готовим текст…"}
        </p>
        {busy ? (
          <button
            type="button"
            className="btn btn-ghost btn-sm button-sm"
            onClick={() => {
              focusSubmitRef.current = true;
              abortRef.current?.abort();
            }}
          >
            Отмена
          </button>
        ) : null}
      </div>

      <div className="import-actions">
        <button
          ref={submitRef}
          className="btn btn-primary button-md"
          type="submit"
          disabled={!ready || busy}
        >
          Начать чтение
        </button>
        <button
          className="btn btn-secondary button-md"
          type="button"
          disabled={busy}
          onClick={() => void run({ kind: "paste", text: SAMPLE_TEXT })}
        >
          Попробовать на примере
        </button>
      </div>
    </form>
  );
}

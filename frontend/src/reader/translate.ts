import { useCallback, useEffect, useRef, useState } from "react";

/** Whole-text translation: Chrome's built-in Translator API only, no server, no paid service (DR4). */

/** From 1024 px two columns fit (DR21); narrower screens and phones are never offered the translation. */
export const TRANSLATE_QUERY = "(min-width: 1024px)";

const HIDDEN_KEY = "reader:translation-hidden";
const AVAILABILITY_TIMEOUT_MS = 3000;
const CONCURRENCY = 2;
const MAX_FAILURES = 2;

interface TranslatorLike {
  translate(text: string, options?: { signal?: AbortSignal }): Promise<string>;
  destroy?: () => void;
}

interface TranslatorStatic {
  availability(options: { sourceLanguage: string; targetLanguage: string }): Promise<string>;
  create(options: {
    sourceLanguage: string;
    targetLanguage: string;
    signal?: AbortSignal;
    monitor?: (monitor: EventTarget) => void;
  }): Promise<TranslatorLike>;
}

function translatorApi(): TranslatorStatic | null {
  const api = (self as unknown as { Translator?: TranslatorStatic }).Translator;
  return api === undefined ? null : api;
}

export type Availability = "unsupported" | "downloadable" | "downloading" | "available";

function toAvailability(status: string): Availability {
  return status === "downloadable" || status === "downloading" || status === "available" ? status : "unsupported";
}

/**
 * Asks Chrome whether en→ru works. A missing API, an unavailable pair and an error are
 * «unsupported». An answer that has not come in `timeoutMs` is reported as «timeout» (an embedded
 * browser may never answer), but a late real answer is still delivered: it enables the feature.
 * Returns the function that stops the report.
 */
export function checkTranslation(
  onStatus: (status: Availability | "timeout") => void,
  timeoutMs: number = AVAILABILITY_TIMEOUT_MS,
): () => void {
  const api = translatorApi();
  if (api === null) {
    onStatus("unsupported");
    return () => undefined;
  }
  let live = true;
  const timer = window.setTimeout(() => live && onStatus("timeout"), timeoutMs);
  api
    .availability({ sourceLanguage: "en", targetLanguage: "ru" })
    .then(toAvailability, (): Availability => "unsupported")
    .then((status) => {
      window.clearTimeout(timer);
      if (live) onStatus(status);
    });
  return () => {
    live = false;
    window.clearTimeout(timer);
  };
}

function readHidden(): boolean {
  try {
    return window.localStorage.getItem(HIDDEN_KEY) === "1";
  } catch {
    return false;
  }
}

function writeHidden(hidden: boolean): void {
  try {
    if (hidden) window.localStorage.setItem(HIDDEN_KEY, "1");
    else window.localStorage.removeItem(HIDDEN_KEY);
  } catch {
    // The preference is a convenience.
  }
}

export type TranslatePhase =
  | "off" // narrow screen or phone: nothing is offered
  | "checking"
  | "unsupported"
  | "offer"
  | "loading"
  | "failed"
  | "active";

export interface TranslateControl {
  phase: TranslatePhase;
  /** Model download progress 0..1, or null while it is not known. */
  progress: number | null;
  translator: TranslatorLike | null;
  start: () => void;
  cancel: () => void;
  hide: () => void;
}

export function useTranslator(wide: boolean): TranslateControl {
  const [phase, setPhase] = useState<TranslatePhase>("checking");
  const [progress, setProgress] = useState<number | null>(null);
  const [translator, setTranslator] = useState<TranslatorLike | null>(null);
  const controller = useRef<AbortController | null>(null);
  const held = useRef<TranslatorLike | null>(null);

  const create = useCallback(async (automatic: boolean) => {
    const api = translatorApi();
    if (api === null) return;
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setProgress(null);
    setPhase("loading");
    try {
      const made = await api.create({
        sourceLanguage: "en",
        targetLanguage: "ru",
        signal: current.signal,
        monitor(monitor) {
          monitor.addEventListener("downloadprogress", (event) => {
            const loaded = (event as Event & { loaded?: number }).loaded;
            if (!current.signal.aborted && typeof loaded === "number") setProgress(loaded);
          });
        },
      });
      if (current.signal.aborted) {
        made.destroy?.();
        return;
      }
      held.current = made;
      setTranslator(made);
      writeHidden(false);
      setPhase("active");
    } catch {
      // Without a user click the model may not be created: then the button is offered quietly.
      if (!current.signal.aborted) setPhase(automatic ? "offer" : "failed");
    }
  }, []);

  useEffect(() => {
    if (!wide) return;
    setPhase("checking");
    return checkTranslation((status) => {
      if (status === "unsupported" || status === "timeout") setPhase("unsupported");
      else if (held.current !== null && !readHidden()) setPhase("active");
      else if (status === "available" && !readHidden()) void create(true);
      else setPhase("offer");
    });
  }, [wide, create]);

  useEffect(
    () => () => {
      controller.current?.abort();
      held.current?.destroy?.();
    },
    [],
  );

  const start = useCallback(() => {
    writeHidden(false);
    if (held.current !== null) {
      setTranslator(held.current);
      setPhase("active");
    } else void create(false);
  }, [create]);

  const cancel = useCallback(() => {
    controller.current?.abort();
    setPhase("offer");
  }, []);

  const hide = useCallback(() => {
    writeHidden(true);
    setPhase("offer");
  }, []);

  return { phase: wide ? phase : "off", progress, translator, start, cancel, hide };
}

export type ParagraphTranslation =
  | { state: "loading" }
  | { state: "done"; text: string }
  /** `final`: it failed twice, so asking again would only repeat the failure (too long, quota). */
  | { state: "error"; final: boolean };

/** Translates the paragraphs asked for, a couple at a time; results stay in memory by paragraph index. */
export class TranslationQueue {
  private results = new Map<number, ParagraphTranslation>();
  private waiting: number[] = [];
  private running = 0;
  private disposed = false;
  private paused = false;
  private failures = new Map<number, number>();
  private abort = new AbortController();

  constructor(
    private translator: TranslatorLike,
    /** Text per paragraph; null for a code block, which is never translated (DR14). */
    private texts: (string | null)[],
    private onChange: () => void,
  ) {}

  get(index: number): ParagraphTranslation | undefined {
    return this.results.get(index);
  }

  request(index: number): void {
    if (this.disposed || this.texts[index] == null || this.results.has(index)) return;
    this.results.set(index, { state: "loading" });
    this.waiting.push(index);
    this.onChange();
    this.pump();
  }

  retry(index: number): void {
    const current = this.results.get(index);
    if (current?.state !== "error" || current.final) return;
    this.results.delete(index);
    this.request(index);
  }

  /** A hidden translation asks for nothing new; what is already asked for finishes and is kept. */
  pause(paused: boolean): void {
    this.paused = paused;
    if (!paused) this.pump();
  }

  dispose(): void {
    this.disposed = true;
    this.waiting = [];
    this.abort.abort();
  }

  private pump(): void {
    while (!this.paused && this.running < CONCURRENCY && this.waiting.length > 0) {
      const index = this.waiting.shift() as number;
      const text = this.texts[index] as string;
      this.running += 1;
      this.translator
        .translate(text, { signal: this.abort.signal })
        .then(
          (result): ParagraphTranslation => ({ state: "done", text: result }),
          (): ParagraphTranslation => {
            const failed = (this.failures.get(index) ?? 0) + 1;
            this.failures.set(index, failed);
            return { state: "error", final: failed >= MAX_FAILURES };
          },
        )
        .then((result) => {
          this.running -= 1;
          if (this.disposed) return;
          this.results.set(index, result);
          this.onChange();
          this.pump();
        });
    }
  }
}

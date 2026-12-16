import { useEffect, useLayoutEffect, useRef, useState } from "react";

import type { Extracted, ReaderToken } from "./api";
import { loadPosition, savePosition } from "./position";
import "./reader.css";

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

function Paragraph({ tokens, index }: { tokens: ReaderToken[]; index: number }) {
  if (isCodeBlock(tokens)) {
    return (
      <pre className="reader-code" data-paragraph={index} tabIndex={0} aria-label="Фрагмент кода">
        <code>{blockSource(tokens[0]?.t ?? "")}</code>
      </pre>
    );
  }
  return (
    <p className="body-7" data-paragraph={index}>
      {tokens.map((token, position) => {
        if (token.kind === "code") return <code key={position}>{inlineSource(token.t)}</code>;
        if (token.lemma === null) return token.t;
        return (
          <span key={position} className="reader-word" data-lemma={token.lemma}>
            {token.t}
          </span>
        );
      })}
    </p>
  );
}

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

export function Reader({ article, onExit }: { article: Extracted; onExit: () => void }) {
  const articleRef = useRef<HTMLElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [percent, setPercent] = useState(0);

  useLayoutEffect(() => {
    const start = loadPosition(article.text_sha256, article.paragraphs.length);
    const target = articleRef.current?.querySelector<HTMLElement>(`[data-paragraph="${start}"]`);
    if (target === null || target === undefined || start === 0) window.scrollTo(0, 0);
    else target.scrollIntoView({ block: "start" });
  }, [article]);

  useEffect(() => {
    titleRef.current?.focus({ preventScroll: true });
  }, [article]);

  useEffect(() => {
    let frame = 0;
    let scrolled = false;
    function update() {
      frame = 0;
      const root = articleRef.current;
      if (root === null) return;
      const elements = Array.from(root.querySelectorAll<HTMLElement>("[data-paragraph]"));
      if (elements.length === 0) return;
      const range = document.documentElement.scrollHeight - window.innerHeight;
      // A text that fits on the screen is already fully read.
      setPercent(range <= 0 ? 100 : Math.min(100, Math.round((window.scrollY / range) * 100)));
      // The position is written only after a real scroll, never on mount.
      if (scrolled) savePosition(article.text_sha256, currentParagraph(elements));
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
  }, [article]);

  return (
    <div className="reader">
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
      <main className="reader-main">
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
          <div lang="en" className="reader-body">
            {article.paragraphs.map((tokens, index) => (
              <Paragraph key={index} tokens={tokens} index={index} />
            ))}
          </div>
        </article>
      </main>
    </div>
  );
}

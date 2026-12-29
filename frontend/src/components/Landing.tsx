import { type ReactNode, useEffect } from "react";

import { PaperPlaneTilt, WarningCircle } from "./Icons";
import type { Extracted } from "../reader/api";
import { ImportZone } from "../reader/ImportZone";

interface LandingProps {
  busy: boolean;
  error: string | null;
  signedIn: boolean;
  accountNavigation?: ReactNode;
  onLogin: () => void;
  onImported: (article: Extracted) => void;
  /** «На сегодня: N · Повторить» for a signed-in user (DR3). */
  dueLine?: ReactNode;
  /** Set when the reader was just closed: focus returns to the page heading. */
  focusTitle: boolean;
  onTitleFocused: () => void;
}

export function Landing({
  busy,
  error,
  signedIn,
  onLogin,
  onImported,
  dueLine,
  focusTitle,
  onTitleFocused,
  accountNavigation,
}: LandingProps) {
  useEffect(() => {
    if (!focusTitle) return;
    document.getElementById("hero-title")?.focus();
    onTitleFocused();
  }, [focusTitle, onTitleFocused]);

  return (
    <div>
      <a className="skip-link btn btn-primary btn-sm button-sm" href="#main">
        Перейти к содержанию
      </a>

      <header className="nav-wrap">
        <nav className="nav" aria-label="Основная навигация">
          <a className="brand title-4" href="#top">
            <span className="brand-mark" aria-hidden="true">
              En
            </span>
            English for Developers
          </a>
          <div className="nav-links title-4">
            <a className="nav-link" href="/trainer">Тренажёр</a>
          </div>
          {signedIn ? accountNavigation : (
            <button
              className="btn btn-ghost btn-sm button-sm btn-telegram nav-login"
              aria-label="Войти через Telegram"
              type="button"
              disabled={busy}
              onClick={onLogin}
            >
              <PaperPlaneTilt />
              <span>
                Войти<span className="nav-login-suffix"> через Telegram</span>
              </span>
            </button>
          )}
        </nav>
      </header>

      <main id="main" tabIndex={-1}>
        <section id="top" className="section" aria-labelledby="hero-title">
          <div className="container hero">
            <div className="hero-copy">
              <h1 id="hero-title" tabIndex={-1} className="heading-1 hero-title">
                Читайте документацию на английском — и понимайте{" "}
                <mark className="hero-mark">каждое</mark> слово
              </h1>
              <p className="body-7 muted">
                Вставьте ссылку или текст, нажмите на незнакомое слово и узнайте его значение в
                контексте.
              </p>
            </div>
            <div className="stack-16">
              <ImportZone onImported={onImported} />
              {dueLine}
              {error === null ? null : (
                <p className="message message-error body-6" role="alert">
                  <WarningCircle />
                  {error}
                </p>
              )}
              {/* The header hides its links on a phone. */}
              <a className="title-3" href="/trainer">Открыть тренажёр →</a>
            </div>
          </div>
        </section>
      </main>

      <footer className="container">
        <div className="footer">
          <p className="body-6 muted">English for Developers · учебный проект</p>
          <a className="body-6" href="#top">
            Наверх
          </a>
        </div>
      </footer>
    </div>
  );
}

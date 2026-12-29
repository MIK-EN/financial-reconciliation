import { type ReactNode, useEffect } from "react";

import type { Extracted } from "../reader/api";
import { Header } from "./Header";
import { Hero } from "./Hero";
import "./landing.css";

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

      <Header
        busy={busy}
        signedIn={signedIn}
        accountNavigation={accountNavigation}
        onLogin={onLogin}
      />

      {/* The next sections of the page go below the first screen. */}
      <main id="main" tabIndex={-1}>
        <Hero error={error} onImported={onImported} dueLine={dueLine} />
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

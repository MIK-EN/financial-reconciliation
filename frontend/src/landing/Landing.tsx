import { type ReactNode, useEffect } from "react";

import { legacyFeatures } from "../features";
import type { Extracted } from "../reader/api";
import { Header } from "./Header";
import { Hero } from "./Hero";
import { HowItWorks } from "./HowItWorks";
import { MentorHome } from "./MentorHome";
import { Showcase } from "./Showcase";
import "./landing.css";

interface LandingProps {
  busy: boolean;
  error: string | null;
  signedIn: boolean;
  accountNavigation?: ReactNode;
  onLogin: () => void;
  onCabinet: () => void;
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
  onCabinet,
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

      <main id="main" tabIndex={-1}>
        {legacyFeatures ? (
          <>
            <Hero error={error} onImported={onImported} dueLine={dueLine} />
            <HowItWorks />
            <Showcase />
          </>
        ) : (
          <MentorHome
            busy={busy}
            error={error}
            signedIn={signedIn}
            onLogin={onLogin}
            onCabinet={onCabinet}
          />
        )}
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

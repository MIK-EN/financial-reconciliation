import type { MouseEvent, ReactNode } from "react";

import { PaperPlaneTilt } from "../components/Icons";
import { legacyFeatures } from "../features";

interface HeaderProps {
  busy: boolean;
  signedIn: boolean;
  accountNavigation?: ReactNode;
  onLogin: () => void;
}

function scrollToTop(event: MouseEvent) {
  // A modified click opens a new tab, as with any link.
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  window.scrollTo({ top: 0 });
}

export function Header({ busy, signedIn, accountNavigation, onLogin }: HeaderProps) {
  return (
    <header className="nav-wrap">
      <nav className="nav" aria-label="Основная навигация">
        <a className="brand title-4" href="/" onClick={scrollToTop}>
          <span className="brand-mark" aria-hidden="true">
            En
          </span>
          <span className="brand-name">English for Developers</span>
        </a>
        {legacyFeatures ? (
          <a className="nav-link title-4" href="/trainer">
            Тренажёр
          </a>
        ) : null}
        {signedIn ? (
          accountNavigation
        ) : (
          <button
            className="btn btn-ghost btn-sm button-sm btn-telegram"
            type="button"
            disabled={busy}
            onClick={onLogin}
          >
            <PaperPlaneTilt />
            <span>Войти</span>
          </button>
        )}
      </nav>
    </header>
  );
}

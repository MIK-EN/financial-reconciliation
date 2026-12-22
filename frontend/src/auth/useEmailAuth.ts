import { useState } from "react";

import type { BrowserContext, PendingRegistration } from "../types";

// The server keeps an unconfirmed sign-up for 15 minutes; "Cancel" must outlive a reload.
const DISMISSED = "eds-signup-dismissed";

function remember(dismissed: boolean) {
  try {
    if (dismissed) window.sessionStorage.setItem(DISMISSED, "1");
    else window.sessionStorage.removeItem(DISMISSED);
  } catch {
    // Storage is blocked: the code screen simply returns after a reload.
  }
}

function wasDismissed(): boolean {
  try {
    return window.sessionStorage.getItem(DISMISSED) === "1";
  } catch {
    return false;
  }
}

/** What the server said about email auth when the page was opened. */
export function useEmailAuth() {
  const [enabled, setEnabled] = useState(false);
  const [pending, setState] = useState<PendingRegistration | null>(null);
  return {
    enabled,
    pending,
    setPending(next: PendingRegistration | null) {
      remember(next === null);
      setState(next);
    },
    /** Returns the sign-up to go back to, if any. */
    restore(context: BrowserContext): PendingRegistration | null {
      setEnabled(context.email_auth_enabled);
      const found =
        context.account === null && !wasDismissed() ? context.pending_registration : null;
      setState(found);
      return found;
    },
  };
}

import { useState } from "react";

import type { BrowserContext } from "../types";

/** `resendAt` is on the client clock, fixed once when the answer arrives. */
export interface PendingSignUp {
  resendAt: number;
}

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

export const dismissSignUp = () => remember(true);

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
  const [pending, setState] = useState<PendingSignUp | null>(null);
  return {
    enabled,
    pending,
    setPending(next: PendingSignUp | null) {
      if (next !== null) remember(false);
      setState(next);
    },
    /** "Cancel": the code screen must not return, even after a reload. */
    dismiss() {
      remember(true);
      setState(null);
    },
    /** Returns the sign-up to go back to, if any. */
    restore(context: BrowserContext): PendingSignUp | null {
      setEnabled(context.email_auth_enabled);
      const server =
        context.account === null && !wasDismissed() ? context.pending_registration : null;
      const found =
        server === null ? null : { resendAt: Date.now() + server.resend_after * 1000 };
      setState(found);
      return found;
    },
  };
}

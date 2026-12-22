import { useState } from "react";

import type { BrowserContext, PendingRegistration } from "../types";

/** What the server said about email auth when the page was opened. */
export function useEmailAuth() {
  const [enabled, setEnabled] = useState(false);
  const [pending, setPending] = useState<PendingRegistration | null>(null);
  return {
    enabled,
    pending,
    setPending,
    restore(context: BrowserContext) {
      setEnabled(context.email_auth_enabled);
      setPending(context.account === null ? context.pending_registration : null);
    },
  };
}

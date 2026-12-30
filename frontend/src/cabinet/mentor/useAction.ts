import { useRef, useState } from "react";

import { errorCode, sessionEnded } from "./api";
import { linkErrorMessage } from "./linksApi";
import { useAlive } from "./useAlive";

/** One request at a time from a form of the links; `onGone` when the link no longer exists. */
export function useAction(onExpired: () => void, fail: () => void, onGone?: () => void) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const alive = useAlive();

  async function run(action: () => Promise<void>) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (caught) {
      if (sessionEnded(caught)) return alive() ? onExpired() : undefined;
      if (onGone && errorCode(caught) === "link_not_found") return onGone();
      setError(linkErrorMessage(caught));
      fail();
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return { error, setError, busy, run };
}

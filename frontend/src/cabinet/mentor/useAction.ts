import { useRef, useState } from "react";

import { errorCode, sessionEnded } from "./api";
import { linkErrorMessage } from "./linksApi";
import { useAlive } from "./useAlive";

const GONE = ["link_not_found", "card_set_not_found", "card_not_found"];

/** One request at a time from a form of an item; `onGone` when the item no longer exists. */
export function useAction(
  onExpired: () => void,
  fail: () => void,
  onGone?: (code?: string) => void,
  describe = linkErrorMessage,
) {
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
      if (onGone && GONE.includes(errorCode(caught) ?? "")) return onGone(errorCode(caught));
      setError(describe(caught));
      fail();
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return { error, setError, busy, run };
}

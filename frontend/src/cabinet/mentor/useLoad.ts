import { type SetStateAction, useEffect, useRef, useState } from "react";

import { errorCode, sessionEnded } from "./api";
import { useAlive } from "./useAlive";

/** One GET with a retry; an ended session leaves for the sign-in form instead. */
export function useLoad<T>(load: () => Promise<T>, onExpired: () => void) {
  const [data, setState] = useState<T | null>(null);
  /** Counts the changes of the data: an answer asked for before one of them is out of date. */
  const revision = useRef(0);
  /** The code of the failure, "" for one without a code; null while all is well. */
  const [failure, setFailure] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [attempt, setAttempt] = useState(0);
  /** Counts the retries that succeeded: the screen announces each and takes the focus. */
  const [recovered, setRecovered] = useState(0);
  const alive = useAlive();
  // Both callbacks are new on every render: only a retry may repeat the request.
  const latest = useRef({ load, onExpired });
  latest.current = { load, onExpired };

  function setData(next: SetStateAction<T | null>) {
    revision.current += 1;
    setState(next);
  }

  useEffect(() => {
    let current = true;
    latest.current.load().then(
      (value) => {
        if (!current) return;
        setData(value);
        setFailure(null);
        setRetrying(false);
        if (attempt > 0) setRecovered((count) => count + 1);
      },
      (caught: unknown) => {
        if (!current) return;
        if (sessionEnded(caught)) return latest.current.onExpired();
        setFailure(errorCode(caught) ?? "");
        setRetrying(false);
      },
    );
    return () => {
      current = false;
    };
  }, [attempt]);

  function retry() {
    if (retrying) return;
    setRetrying(true);
    setAttempt((count) => count + 1);
  }

  /** Reads the data again behind the screen; a failure leaves what is shown. */
  function refresh() {
    const asked = revision.current;
    latest.current.load().then(
      (value) => {
        if (!alive()) return;
        // Something changed on the screen meanwhile: ask again rather than bring it back.
        if (revision.current !== asked) return refresh();
        setData(value);
        setFailure(null);
      },
      (caught: unknown) => alive() && sessionEnded(caught) && latest.current.onExpired(),
    );
  }

  return { data, setData, failure, retrying, recovered, retry, refresh };
}

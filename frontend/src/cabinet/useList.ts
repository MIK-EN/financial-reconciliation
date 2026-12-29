import { useEffect, useRef, useState } from "react";

import { isAbort } from "../reader/api";

export type Load<T> = { status: "loading" } | { status: "error" } | { status: "ready"; data: T };

/** One read of a list: loading, failed (with a retry) or ready; `edit` changes the loaded copy in memory. */
export function useList<T>(read: (signal: AbortSignal) => Promise<T>, version = 0) {
  const [load, setLoad] = useState<Load<T>>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const readRef = useRef(read);
  readRef.current = read;
  useEffect(() => {
    const controller = new AbortController();
    setLoad({ status: "loading" });
    readRef
      .current(controller.signal)
      .then((data) => setLoad({ status: "ready", data }))
      .catch((caught: unknown) => {
        if (isAbort(caught)) return;
        // An ended session is noticed by the statistics request of the same page: no second logout here.
        setLoad({ status: "error" });
      });
    return () => controller.abort();
  }, [attempt, version]);
  return {
    load,
    retry: () => setAttempt((count) => count + 1),
    edit: (change: (data: T) => T) =>
      setLoad((current) => (current.status === "ready" ? { status: "ready", data: change(current.data) } : current)),
  };
}

export type List<T> = ReturnType<typeof useList<T[]>>;

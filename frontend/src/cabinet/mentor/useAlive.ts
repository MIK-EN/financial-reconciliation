import { useCallback, useEffect, useRef } from "react";

/** False once the component is gone: a late answer must not act for it. */
export function useAlive() {
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  return useCallback(() => alive.current, []);
}

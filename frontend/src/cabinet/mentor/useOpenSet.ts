import { useEffect, useState } from "react";

const read = () => new URLSearchParams(window.location.search).get("set");

/** `/account?set=<id>`: the set being studied; a reload and «Назад» keep to the address. */
export function useOpenSet() {
  const [setId, setSetId] = useState(read);
  useEffect(() => {
    const restore = () => setSetId(read());
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);
  function open(next: string | null) {
    const url = next === null ? "/account" : `/account?set=${encodeURIComponent(next)}`;
    window.history.pushState({ screen: "account" }, "", url);
    setSetId(next);
    window.scrollTo(0, 0);
  }
  return [setId, open] as const;
}

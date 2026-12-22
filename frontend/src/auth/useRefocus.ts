import { useEffect, useRef, useState } from "react";

/**
 * Disabled controls drop the focus. After a failed attempt it goes, once, to the
 * field to fix or to the submit button, never while the person is typing.
 */
export function useRefocus() {
  const form = useRef<HTMLFormElement>(null);
  const [failures, setFailures] = useState(0);
  useEffect(() => {
    if (failures === 0) return;
    form.current
      ?.querySelector<HTMLElement>('[aria-invalid="true"], button[type="submit"]')
      ?.focus();
  }, [failures]);
  return { form, fail: () => setFailures((count) => count + 1) };
}

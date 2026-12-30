import { useEffect, useRef, useState } from "react";

/**
 * The end of a request may move the focus only if nobody took it elsewhere:
 * it is on the body (the control vanished or was disabled) or still inside `container`.
 */
export function canTakeFocus(container: Element | null): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || container?.contains(active) === true;
}

/** `useRefocus` of the sign-in forms, under the rule above. */
export function useFormRefocus() {
  const form = useRef<HTMLFormElement>(null);
  const [failures, setFailures] = useState(0);
  useEffect(() => {
    if (failures === 0 || !canTakeFocus(form.current)) return;
    form.current
      ?.querySelector<HTMLElement>('[aria-invalid="true"], button[type="submit"]')
      ?.focus();
  }, [failures]);
  return { form, fail: () => setFailures((count) => count + 1) };
}

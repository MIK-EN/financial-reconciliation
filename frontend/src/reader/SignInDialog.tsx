import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { POPUP_ID } from "./WordPopup";
import "./signin.css";

const FOCUSABLE =
  "a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), " +
  "textarea:not(:disabled), [tabindex]:not([tabindex='-1'])";

/**
 * Modal sign-in over the reader (DR11): the article, the open word and the position stay
 * where they are. `children` is the form; its heading names the dialog.
 */
export function SignInDialog({
  busy,
  onCancel,
  children,
}: {
  /** A sign-in is in flight: closing now would drop the waiting word, so it is refused. */
  busy: boolean;
  onCancel: () => void;
  children: ReactNode;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);

  // Read while rendering: once the dialog is committed the reader behind it is inert.
  const [origin] = useState(() => document.activeElement);

  useEffect(() => {
    dialogRef.current?.focus();
    return () => {
      // Back to the button that opened the dialog; if it is gone, to the word's popup.
      const target =
        origin instanceof HTMLElement && origin.isConnected ? origin : document.getElementById(POPUP_ID);
      target?.focus({ preventScroll: true });
    };
  }, [origin]);

  // Escape works wherever the focus is. The capture phase keeps the key from the popup under
  // the dialog (it listens on the document too).
  const cancel = useRef(onCancel);
  cancel.current = busy ? () => undefined : onCancel;
  useEffect(() => {
    function onEscape(event: globalThis.KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      cancel.current();
    }
    document.addEventListener("keydown", onEscape, true);
    return () => document.removeEventListener("keydown", onEscape, true);
  }, []);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Tab") return;
    const dialog = dialogRef.current;
    if (dialog === null) return;
    const items = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE));
    const first = items[0];
    const last = items[items.length - 1];
    const current = document.activeElement;
    if (first === undefined || last === undefined) {
      event.preventDefault();
    } else if (event.shiftKey && (current === first || current === dialog)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && current === last) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    // A click on the dimmed backdrop is «Отмена»; the popup under it ignores the click.
    <div
      className="signin-backdrop"
      data-modal-backdrop=""
      onClick={(event) => {
        if (event.target === event.currentTarget) cancel.current();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="account-title"
        tabIndex={-1}
        className="signin-dialog"
        onKeyDown={onKeyDown}
      >
        {children}
      </div>
    </div>
  );
}

import { type FormEvent, useEffect, useId, useRef, useState } from "react";

import { canTakeFocus, useFormRefocus } from "./focus";
import { useAction } from "./useAction";

export interface Field {
  label: string;
  max: number;
  empty: string;
  url?: true;
}

/** Adds an item, or changes one when `onCancel` is given. */
export function FieldsForm({
  fields,
  initial = fields.map(() => ""),
  addLabel,
  onSend,
  onCancel,
  onStart,
  onGone,
  onExpired,
  describe,
}: {
  fields: Field[];
  initial?: string[];
  addLabel?: string;
  /** `opened` is what the form started with, to send only what was changed. */
  onSend: (values: string[], opened: string[]) => Promise<void>;
  onCancel?: () => void;
  onStart?: () => void;
  onGone?: (code?: string) => void;
  onExpired: () => void;
  describe?: (caught: unknown) => string;
}) {
  const [opened] = useState(initial);
  const [values, setValues] = useState(initial);
  const [invalid, setInvalid] = useState<number | null>(null);
  const [sent, setSent] = useState(0);
  const first = useRef<HTMLInputElement>(null);
  const { form, fail } = useFormRefocus();
  const { error, setError, busy, run } = useAction(onExpired, fail, onGone, describe);
  const errorId = useId();

  useEffect(() => {
    if (sent > 0 && canTakeFocus(form.current)) first.current?.focus();
  }, [sent, form]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    onStart?.();
    setInvalid(null);
    const trimmed = values.map((value) => value.trim());
    const wrong = fields.findIndex(({ url }, index) =>
      url ? !trimmed[index]!.toLowerCase().startsWith("https://") : !trimmed[index],
    );
    if (wrong >= 0) {
      setError(fields[wrong]!.empty);
      setInvalid(wrong);
      return fail();
    }
    void run(async () => {
      await onSend(trimmed, opened);
      // The form of a new item stays on the screen: empty it for the next one.
      if (!onCancel) {
        setValues(initial);
        setSent((count) => count + 1);
      }
    });
  }

  return (
    <form ref={form} className="stack-12 mentor-form" onSubmit={submit} noValidate>
      {fields.map(({ label, max, url }, index) => (
        <label key={label} className="field">
          <span className="title-4">{label}</span>
          <input
            className="input"
            autoComplete="off"
            disabled={busy}
            aria-invalid={invalid === index}
            aria-describedby={invalid === index ? errorId : undefined}
            type={url ? "url" : undefined}
            placeholder={url ? "https://" : undefined}
            ref={index === 0 ? first : undefined}
            value={values[index]}
            maxLength={max}
            autoFocus={index === 0 && onCancel !== undefined}
            onChange={(event) => setValues(values.map((value, at) => (at === index ? event.target.value : value)))}
          />
        </label>
      ))}
      {error === null ? null : (
        <p id={errorId} className="caption-4 field-error" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button className="btn btn-primary btn-sm button-sm" type="submit" disabled={busy}>
          {onCancel ? "Сохранить" : addLabel}
        </button>
        {onCancel && (
          <button className="btn btn-ghost btn-sm button-sm" type="button" disabled={busy} onClick={onCancel}>
            Отмена
          </button>
        )}
      </div>
    </form>
  );
}

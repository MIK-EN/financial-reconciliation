import { type FormEvent, useEffect, useId, useRef, useState } from "react";

import { canTakeFocus, useFormRefocus } from "./focus";
import { TITLE_MAX, URL_MAX } from "./linksApi";
import { useAction } from "./useAction";

export const LABELS = {
  board: { title: "Название доски", url: "Ссылка на доску", add: "Добавить доску" },
  call: { title: "Название звонка", url: "Ссылка на звонок", add: "Добавить ссылку" },
};

/** Adds a link, or changes one when `onCancel` is given. */
export function LinkForm({
  labels,
  initial = { title: "", url: "" },
  onSend,
  onCancel,
  onStart,
  onGone,
  onExpired,
}: {
  labels: (typeof LABELS)["board"];
  initial?: { title: string; url: string };
  /** `opened` is what the form started with, to send only what was changed. */
  onSend: (title: string, url: string, opened: { title: string; url: string }) => Promise<void>;
  onCancel?: () => void;
  onStart?: () => void;
  onGone?: () => void;
  onExpired: () => void;
}) {
  const [opened] = useState(initial);
  const [title, setTitle] = useState(initial.title);
  const [url, setUrl] = useState(initial.url);
  const [invalid, setInvalid] = useState<"title" | "url" | null>(null);
  const [sent, setSent] = useState(0);
  const first = useRef<HTMLInputElement>(null);
  const { form, fail } = useFormRefocus();
  const { error, setError, busy, run } = useAction(onExpired, fail, onGone);
  const errorId = useId();

  useEffect(() => {
    if (sent > 0 && canTakeFocus(form.current)) first.current?.focus();
  }, [sent, form]);

  function refuse(message: string, field: "title" | "url") {
    setError(message);
    setInvalid(field);
    fail();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    onStart?.();
    setInvalid(null);
    if (!title.trim()) return refuse("Введите название.", "title");
    if (!url.trim().toLowerCase().startsWith("https://")) {
      return refuse("Нужна ссылка, начинающаяся с https://.", "url");
    }
    void run(async () => {
      await onSend(title.trim(), url.trim(), opened);
      // The form of a new link stays on the screen: empty it for the next one.
      if (!onCancel) {
        setTitle("");
        setUrl("");
        setSent((count) => count + 1);
      }
    });
  }

  const field = (name: "title" | "url") => ({
    className: "input",
    autoComplete: "off",
    disabled: busy,
    "aria-invalid": invalid === name,
    "aria-describedby": invalid === name ? errorId : undefined,
  });

  return (
    <form ref={form} className="stack-12 mentor-form" onSubmit={submit} noValidate>
      <label className="field">
        <span className="title-4">{labels.title}</span>
        <input
          {...field("title")}
          ref={first}
          value={title}
          maxLength={TITLE_MAX}
          autoFocus={onCancel !== undefined}
          onChange={(event) => setTitle(event.target.value)}
        />
      </label>
      <label className="field">
        <span className="title-4">{labels.url}</span>
        <input
          {...field("url")}
          type="url"
          value={url}
          maxLength={URL_MAX}
          placeholder="https://"
          onChange={(event) => setUrl(event.target.value)}
        />
      </label>
      {error === null ? null : (
        <p id={errorId} className="caption-4 field-error" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button className="btn btn-primary btn-sm button-sm" type="submit" disabled={busy}>
          {onCancel ? "Сохранить" : labels.add}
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

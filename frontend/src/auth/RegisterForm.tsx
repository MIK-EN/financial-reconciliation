import { type FormEvent, useEffect, useRef, useState } from "react";

import { WarningCircle } from "../components/Icons";
import { startRegistration } from "./api";
import { authErrorMessage } from "./errors";
import { passwordError, PasswordField } from "./PasswordField";

export function RegisterForm({
  runId,
  getCsrfToken,
  onSent,
  onCancel,
}: {
  runId: string | null;
  getCsrfToken: () => Promise<string>;
  onSent: (email: string, resendAt: number) => void;
  onCancel: () => void;
}) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<{ email?: string; password?: string }>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const [failures, setFailures] = useState(0);

  // Disabled controls drop the focus. Move it once per failed attempt, never
  // while the person is typing the correction.
  useEffect(() => {
    if (failures === 0) return;
    form.current
      ?.querySelector<HTMLElement>('[aria-invalid="true"], button[type="submit"]')
      ?.focus();
  }, [failures]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const found = {
      email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
        ? undefined
        : "Введите адрес вида name@example.com.",
      password: passwordError(password),
    };
    setErrors(found);
    if (found.email !== undefined || found.password !== undefined) {
      setFailures((count) => count + 1);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const address = email.trim();
      const sent = await startRegistration(await getCsrfToken(), {
        email: address,
        password,
        run_id: runId,
      });
      onSent(address, Date.now() + sent.resend_after * 1000);
    } catch (caught) {
      setError(authErrorMessage(caught));
      setBusy(false);
      setFailures((count) => count + 1);
    }
  }

  return (
    <form ref={form} className="stack-16" onSubmit={(event) => void handleSubmit(event)} noValidate>
      <div className="stack-4">
        <label className="field">
          <span className="title-4">Email</span>
          <input
            className="input"
            name="email"
            type="email"
            autoComplete="email"
            maxLength={254}
            required
            autoFocus
            value={email}
            disabled={busy}
            aria-invalid={errors.email !== undefined}
            aria-describedby="email-note"
            onChange={(event) => {
              setEmail(event.target.value);
              setErrors((current) => ({ ...current, email: undefined }));
            }}
          />
        </label>
        <span
          id="email-note"
          className={errors.email === undefined ? "caption-5 muted" : "caption-4 field-error"}
        >
          {errors.email ?? "Пришлём на него код подтверждения"}
        </span>
      </div>
      <PasswordField
        value={password}
        error={errors.password}
        disabled={busy}
        onChange={(value) => {
          setPassword(value);
          setErrors((current) => ({ ...current, password: undefined }));
        }}
      />
      {error === null ? null : (
        <p className="message message-error body-6" role="alert">
          <WarningCircle />
          {error}
        </p>
      )}
      <div className="actions">
        <button className="btn btn-primary button-md" type="submit" disabled={busy}>
          {busy ? "Отправляем…" : "Получить код"}
        </button>
        <button className="btn btn-ghost button-md" type="button" disabled={busy} onClick={onCancel}>
          Отмена
        </button>
      </div>
    </form>
  );
}

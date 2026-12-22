import { useState } from "react";

export const PASSWORD_MIN = 15;
export const PASSWORD_MAX = 128;

export function passwordError(password: string): string | undefined {
  if (password.length < PASSWORD_MIN) {
    return `Пароль короче ${PASSWORD_MIN} символов. Добавьте ещё ${PASSWORD_MIN - password.length}.`;
  }
  return password.length > PASSWORD_MAX
    ? `Пароль длиннее ${PASSWORD_MAX} символов.`
    : undefined;
}

/** A new password is typed once; the toggle replaces a confirmation field. */
export function PasswordField({
  value,
  error,
  disabled,
  onChange,
}: {
  value: string;
  error: string | undefined;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const [shown, setShown] = useState(false);
  return (
    <div className="stack-4">
      <label className="field">
        <span className="title-4">Пароль</span>
        <input
          className="input"
          name="new-password"
          type={shown ? "text" : "password"}
          autoComplete="new-password"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={PASSWORD_MAX}
          required
          value={value}
          disabled={disabled}
          aria-invalid={error !== undefined}
          aria-describedby="new-password-note"
          onChange={(event) => onChange(event.target.value)}
        />
      </label>
      <span
        id="new-password-note"
        className={error === undefined ? "caption-5 muted" : "caption-4 field-error"}
      >
        {error ?? `Не короче ${PASSWORD_MIN} символов`}
      </span>
      <label className="auth-check caption-5">
        <input type="checkbox" checked={shown} onChange={(event) => setShown(event.target.checked)} />
        Показать пароль
      </label>
    </div>
  );
}

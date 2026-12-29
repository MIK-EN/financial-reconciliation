import { type FormEvent, useState } from "react";

import { LockSimple, PaperPlaneTilt, WarningCircle } from "./Icons";

/** null hides the Telegram option entirely (Telegram login is not configured). */
export type TelegramOption =
  | { status: "loading" }
  | { status: "ready"; onClick: () => void }
  | { status: "unavailable" };

interface AccountFormProps {
  busy: boolean;
  error: string | null;
  onSubmit: (username: string, password: string) => Promise<void>;
  onCancel: () => void;
  telegram: TelegramOption | null;
  /** Replaces the default lead-in line, for a form shown in another context. */
  intro?: string;
  /** Set when accounts are created by email: one field for email or username. */
  emailSignUp?: () => void;
  onForgot?: () => void;
}

const PASSWORD_MAX = 128;

interface FieldErrors {
  username?: string;
  password?: string;
}

function validate(username: string, password: string): FieldErrors {
  const errors: FieldErrors = {};
  if (username.trim() === "") errors.username = "Введите логин.";
  if (password === "") errors.password = "Введите пароль.";
  else if (password.length > PASSWORD_MAX) {
    errors.password = `Пароль длиннее ${PASSWORD_MAX} символов.`;
  }
  return errors;
}

export function TelegramBlock({
  option,
  isRegister,
  busy,
}: {
  option: TelegramOption;
  isRegister: boolean;
  busy: boolean;
}) {
  if (option.status === "unavailable") {
    return (
      <p className="body-6 muted" role="status">
        Вход через Telegram сейчас недоступен. Используйте логин и пароль.
      </p>
    );
  }
  return (
    <div className="stack-4">
      <button
        className="btn btn-secondary btn-block btn-telegram button-md"
        type="button"
        disabled={busy || option.status === "loading"}
        onClick={option.status === "ready" ? option.onClick : undefined}
      >
        <PaperPlaneTilt />
        {isRegister ? "Зарегистрироваться через Telegram" : "Войти через Telegram"}
      </button>
      <span className="caption-5 muted">
        {isRegister
          ? "Без логина и пароля: аккаунт будет привязан к вашему Telegram."
          : "Войдите или создайте аккаунт сразу."}
      </span>
    </div>
  );
}

export function AccountForm({
  busy,
  error,
  onSubmit,
  onCancel,
  telegram,
  intro,
  emailSignUp,
  onForgot,
}: AccountFormProps) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const errors = validate(username, password);
    setFieldErrors(errors);
    if (errors.username !== undefined || errors.password !== undefined) return;
    void onSubmit(username, password);
  }

  return (
    <section className="card stack-16" aria-labelledby="account-title" style={{ maxWidth: 520 }}>
      <div className="stack-4">
        <h2 id="account-title" className="heading-5">
          Войти
        </h2>
        <p className="body-6 muted">{intro ?? "Войдите, чтобы открыть кабинет."}</p>
      </div>
      {telegram === null ? null : (
        <>
          <TelegramBlock option={telegram} isRegister={false} busy={busy} />
          <p className="divider caption-5">
            {emailSignUp === undefined ? "или логин и пароль" : "или почта и пароль"}
          </p>
        </>
      )}
      {emailSignUp === undefined ? (
        <p className="message message-warning body-6">
          <LockSimple />
          В первой версии нет восстановления пароля. Если вы его забудете, восстановить доступ к
          аккаунту не получится.
        </p>
      ) : null}
      <form className="stack-16" onSubmit={handleSubmit} noValidate>
        <label className="field">
          <span className="title-4">{emailSignUp === undefined ? "Логин" : "Email или логин"}</span>
          <input
            className="input"
            name="username"
            autoComplete="username"
            maxLength={emailSignUp === undefined ? 32 : 254}
            autoCapitalize="none"
            spellCheck={false}
            required
            value={username}
            disabled={busy}
            aria-invalid={fieldErrors.username !== undefined}
            aria-describedby="username-note"
            onChange={(event) => {
              setUsername(event.target.value);
              setFieldErrors((current) => ({ ...current, username: undefined }));
            }}
          />
          <span
            id="username-note"
            className={fieldErrors.username === undefined ? "caption-5 muted" : "caption-4 field-error"}
          >
            {fieldErrors.username}
          </span>
        </label>
        <label className="field">
          <span className="title-4">Пароль</span>
          <input
            className="input"
            name="password"
            type="password"
            autoComplete="current-password"
            maxLength={PASSWORD_MAX}
            required
            value={password}
            disabled={busy}
            aria-invalid={fieldErrors.password !== undefined}
            aria-describedby="password-note"
            onChange={(event) => {
              setPassword(event.target.value);
              setFieldErrors((current) => ({ ...current, password: undefined }));
            }}
          />
          <span
            id="password-note"
            className={fieldErrors.password === undefined ? "caption-5 muted" : "caption-4 field-error"}
          >
            {fieldErrors.password}
          </span>
        </label>
        {onForgot === undefined ? null : (
          <p className="body-6">
            <button className="btn btn-ghost btn-sm button-sm" type="button" onClick={onForgot}>
              Забыли пароль?
            </button>
          </p>
        )}
        {error === null ? null : (
          <p className="message message-error body-6" role="alert">
            <WarningCircle />
            {error}
          </p>
        )}
        <div className="actions">
          <button className="btn btn-primary button-md" type="submit" disabled={busy}>
            {busy ? "Входим…" : "Войти"}
          </button>
          <button className="btn btn-ghost button-md" type="button" disabled={busy} onClick={onCancel}>
            Отмена
          </button>
        </div>
      </form>
      {emailSignUp === undefined ? null : (
        <p className="body-6 muted">
          Нет аккаунта?{" "}
          <button className="btn btn-ghost btn-sm button-sm" type="button" onClick={emailSignUp}>
            Зарегистрироваться
          </button>
        </p>
      )}
    </section>
  );
}

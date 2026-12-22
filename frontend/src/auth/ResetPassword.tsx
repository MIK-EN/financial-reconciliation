import { type FormEvent, useState } from "react";

import { ApiRequestError, getContext } from "../api";
import { FlowShell } from "../components/FlowShell";
import { WarningCircle } from "../components/Icons";
import { resetPassword } from "./api";
import { authErrorMessage } from "./errors";
import { passwordError, PasswordField } from "./PasswordField";
import "./auth.css";

/** A separate page: it runs without the main app and its third-party scripts. */
export function ResetPassword({ token }: { token: string | null }) {
  const [password, setPassword] = useState("");
  const [fieldError, setFieldError] = useState<string>();
  const [error, setError] = useState<string | null>(null);
  const [dead, setDead] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [signedInAs, setSignedInAs] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const invalid = passwordError(password);
    setFieldError(invalid);
    if (invalid !== undefined || token === null) return;
    setBusy(true);
    setError(null);
    try {
      await resetPassword(token, password);
      setPassword("");
      // Another account may still be signed in here; the reset did not end it.
      const account = await getContext()
        .then((context) => context.account)
        .catch(() => null);
      setSignedInAs(account === null ? null : (account.username ?? account.email ?? "Telegram"));
      setDone(true);
    } catch (caught) {
      if (caught instanceof ApiRequestError && caught.body?.code === "invalid_token") {
        setDead(true);
      } else {
        setError(authErrorMessage(caught));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <FlowShell onHome={() => window.location.assign("/")} busy={busy}>
      <section className="card stack-16" aria-labelledby="reset-title" style={{ maxWidth: 520 }}>
        <h1 id="reset-title" className="heading-5">
          Новый пароль
        </h1>
        {done ? (
          <>
            <p className="message message-success body-6" role="status">
              Пароль изменён. Все прежние входы завершены.
            </p>
            {signedInAs === null ? null : (
              <p className="body-6">
                Здесь открыт аккаунт {signedInAs}. Выйдите из него, чтобы войти с новым паролем.
              </p>
            )}
            <a className="btn btn-primary button-md" href="/account">
              {signedInAs === null ? "Войти" : "Открыть кабинет"}
            </a>
          </>
        ) : token === null || dead ? (
          <>
            <p className="body-6" role="alert">
              {dead
                ? "Ссылка больше не действует. Запросите новую на экране входа."
                : "Откройте ссылку из письма ещё раз: страница не хранит её после обновления."}
            </p>
            <a className="btn btn-secondary button-md" href="/account">
              К экрану входа
            </a>
          </>
        ) : (
          <form className="stack-16" onSubmit={(event) => void handleSubmit(event)} noValidate>
            <PasswordField
              value={password}
              error={fieldError}
              disabled={busy}
              onChange={(value) => {
                setPassword(value);
                setFieldError(undefined);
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
                {busy ? "Сохраняем…" : "Сохранить пароль"}
              </button>
            </div>
          </form>
        )}
      </section>
    </FlowShell>
  );
}

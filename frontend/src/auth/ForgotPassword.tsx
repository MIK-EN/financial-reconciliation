import { type FormEvent, useState } from "react";

import { WarningCircle } from "../components/Icons";
import { forgotPassword } from "./api";
import { EmailField, looksLikeEmail } from "./EmailField";
import { authErrorMessage } from "./errors";
import { useRefocus } from "./useRefocus";
import "./auth.css";

export function ForgotPassword({ onBack }: { onBack: () => void }) {
  const [email, setEmail] = useState("");
  const [fieldError, setFieldError] = useState<string>();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const { form, fail } = useRefocus();

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!looksLikeEmail(email)) {
      setFieldError("Введите адрес вида name@example.com.");
      fail();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await forgotPassword(email.trim());
      setSent(true);
    } catch (caught) {
      setError(authErrorMessage(caught));
      fail();
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack-16" aria-labelledby="account-title" style={{ maxWidth: 520 }}>
      <h2 id="account-title" className="heading-5">
        Восстановить пароль
      </h2>
      {sent ? (
        <>
          <p className="message message-success body-6" role="status">
            Если такой адрес зарегистрирован, мы отправили на него ссылку. Она действует 30 минут.
          </p>
          <div className="actions">
            <button className="btn btn-primary button-md" type="button" onClick={onBack}>
              Вернуться ко входу
            </button>
          </div>
        </>
      ) : (
        <form ref={form} className="stack-16" onSubmit={(event) => void handleSubmit(event)} noValidate>
          <EmailField
            value={email}
            error={fieldError}
            note="Пришлём на него ссылку для нового пароля"
            disabled={busy}
            onChange={(value) => {
              setEmail(value);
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
              {busy ? "Отправляем…" : "Получить ссылку"}
            </button>
            <button className="btn btn-ghost button-md" type="button" onClick={onBack}>
              Назад
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

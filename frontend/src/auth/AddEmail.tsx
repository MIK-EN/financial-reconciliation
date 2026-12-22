import { type FormEvent, useState } from "react";

import { ApiRequestError } from "../api";
import { WarningCircle } from "../components/Icons";
import { confirmAddingEmail, startAddingEmail } from "./api";
import { CODE_LENGTH, CodeInput } from "./CodeInput";
import { EmailField, looksLikeEmail } from "./EmailField";
import { authErrorMessage } from "./errors";
import "./auth.css";

/** The cabinet's soft request to an account that cannot recover its password. */
export function AddEmail({
  csrfToken,
  onAdded,
}: {
  csrfToken: string;
  onAdded: (email: string) => void;
}) {
  const [step, setStep] = useState<"offer" | "email" | "code">("offer");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [fieldError, setFieldError] = useState<string>();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (caught) {
      setError(authErrorMessage(caught));
      if (caught instanceof ApiRequestError && caught.body?.code === "code_expired") {
        setStep("email");
      }
    } finally {
      setBusy(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (step === "email") {
      if (!looksLikeEmail(email)) {
        setFieldError("Введите адрес вида name@example.com.");
        return;
      }
      void run(async () => {
        await startAddingEmail(csrfToken, email.trim());
        setCode("");
        setStep("code");
      });
    } else if (code.length === CODE_LENGTH) {
      void run(async () => onAdded(await confirmAddingEmail(csrfToken, code)));
    } else {
      setError(`Введите все ${CODE_LENGTH} цифр.`);
    }
  }

  return (
    <section className="card stack-16" aria-labelledby="add-email-title">
      <div className="stack-4">
        <h2 id="add-email-title" className="heading-6">
          Добавьте почту
        </h2>
        <p className="body-6 muted">
          Она нужна, чтобы восстановить доступ, если вы забудете пароль.
        </p>
      </div>
      {step === "offer" ? (
        <div className="actions">
          <button className="btn btn-secondary button-md" type="button" onClick={() => setStep("email")}>
            Добавить почту
          </button>
        </div>
      ) : (
        <form className="stack-16" onSubmit={handleSubmit} noValidate style={{ maxWidth: 520 }}>
          {step === "email" ? (
            <EmailField
              value={email}
              error={fieldError}
              note="Пришлём на него код подтверждения"
              disabled={busy}
              onChange={(value) => {
                setEmail(value);
                setFieldError(undefined);
              }}
            />
          ) : (
            <>
              <p className="body-6">Мы отправили код на {email.trim()}. Он действует 15 минут.</p>
              <CodeInput
                value={code}
                invalid={error !== null}
                disabled={busy}
                inputRef={null}
                onChange={(value) => {
                  setCode(value);
                  setError(null);
                }}
              />
            </>
          )}
          {error === null ? null : (
            <p className="message message-error body-6" role="alert">
              <WarningCircle />
              {error}
            </p>
          )}
          <div className="actions">
            <button className="btn btn-primary button-md" type="submit" disabled={busy}>
              {step === "email" ? "Получить код" : "Подтвердить"}
            </button>
            <button
              className="btn btn-ghost button-md"
              type="button"
              onClick={() => {
                setError(null);
                setStep(step === "code" ? "email" : "offer");
              }}
            >
              {step === "code" ? "Изменить адрес" : "Не сейчас"}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

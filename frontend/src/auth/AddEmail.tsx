import { type FormEvent, useEffect, useRef, useState } from "react";

import { ApiRequestError } from "../api";
import { WarningCircle } from "../components/Icons";
import { confirmAddingEmail, startAddingEmail } from "./api";
import { CODE_LENGTH, CodeInput } from "./CodeInput";
import { EmailField, looksLikeEmail } from "./EmailField";
import { authErrorMessage } from "./errors";
import { useRefocus } from "./useRefocus";
import "./auth.css";

// The letter outlives a reload or a visit to another cabinet page: so must the code step.
const SENT = "eds-add-email";
const CODE_LIFETIME = 15 * 60 * 1000;

function sentAddress(): string | null {
  try {
    const value = JSON.parse(window.sessionStorage.getItem(SENT) ?? "null") as {
      email: string;
      until: number;
    } | null;
    return value !== null && value.until > Date.now() ? value.email : null;
  } catch {
    return null;
  }
}

function rememberSent(email: string | null) {
  try {
    if (email === null) window.sessionStorage.removeItem(SENT);
    else {
      const value = { email, until: Date.now() + CODE_LIFETIME };
      window.sessionStorage.setItem(SENT, JSON.stringify(value));
    }
  } catch {
    // Storage is blocked: the address has to be typed again after a reload.
  }
}

/** The cabinet's soft request to an account that cannot recover its password. */
export function AddEmail({
  csrfToken,
  onAdded,
  onExpired,
}: {
  csrfToken: string;
  onAdded: (email: string) => void;
  onExpired: () => void;
}) {
  const [sentTo, setSentTo] = useState(sentAddress);
  const [step, setStep] = useState<"offer" | "email" | "code">(sentTo === null ? "offer" : "code");
  const [email, setEmail] = useState(sentTo ?? "");
  const [wrong, setWrong] = useState(false);
  const codeInput = useRef<HTMLInputElement>(null);
  const { form, fail } = useRefocus();
  const [code, setCode] = useState("");
  const [fieldError, setFieldError] = useState<string>();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (step === "code" && !busy) codeInput.current?.focus();
  }, [step, busy]);

  function sent(address: string | null) {
    rememberSent(address);
    setSentTo(address);
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setWrong(false);
    try {
      await action();
    } catch (caught) {
      const code = caught instanceof ApiRequestError ? caught.body?.code : undefined;
      if (code === "authentication_required") return onExpired();
      // The cooldown of the same address: the letter already sent still works.
      if (code === "rate_limited" && step === "email" && email.trim() === sentTo) {
        setStep("code");
        return;
      }
      setError(authErrorMessage(caught));
      setWrong(code === "invalid_code");
      if (code === "code_expired") {
        sent(null);
        setStep("email");
      } else if (step === "email") fail();
    } finally {
      setBusy(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (step === "email") {
      if (!looksLikeEmail(email)) {
        setFieldError("Введите адрес вида name@example.com.");
        fail();
        return;
      }
      void run(async () => {
        await startAddingEmail(csrfToken, email.trim());
        sent(email.trim());
        setCode("");
        setStep("code");
      });
    } else if (code.length === CODE_LENGTH) {
      void run(async () => {
        const added = await confirmAddingEmail(csrfToken, code);
        sent(null);
        onAdded(added);
      });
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
        <form
          ref={form}
          className="stack-16"
          onSubmit={handleSubmit}
          noValidate
          style={{ maxWidth: 520 }}
        >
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
                invalid={wrong}
                disabled={busy}
                inputRef={codeInput}
                onChange={(value) => {
                  setCode(value);
                  setError(null);
                  setWrong(false);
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
              disabled={busy}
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

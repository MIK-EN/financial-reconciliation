import { type FormEvent, useEffect, useRef, useState } from "react";

import { ApiRequestError } from "../api";
import { WarningCircle } from "../components/Icons";
import type { AccountContext } from "../types";
import { confirmRegistration, resendCode } from "./api";
import { CODE_LENGTH, CodeInput } from "./CodeInput";
import { authErrorMessage } from "./errors";

function useSecondsLeft(until: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [until]);
  return Math.max(0, Math.ceil((until - now) / 1000));
}

export function CodeStep({
  email,
  resendAt,
  canResend,
  onResent,
  getCsrfToken,
  onConfirmed,
  onRestart,
  onCancel,
}: {
  /** Null after a reload: the server does not repeat the address. */
  email: string | null;
  resendAt: number;
  /** False with the flag off: a sent code still works, a new one is not issued. */
  canResend: boolean;
  onResent: (resendAt: number) => void;
  getCsrfToken: () => Promise<string>;
  onConfirmed: (account: AccountContext) => void;
  onRestart: () => void;
  onCancel: () => void;
}) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  const [wrong, setWrong] = useState(false);
  const [nextResend, setNextResend] = useState(resendAt);
  const left = useSecondsLeft(nextResend);
  const input = useRef<HTMLInputElement>(null);
  const restart = useRef<HTMLButtonElement>(null);

  // After an answer the focus returns to the code, or to the only way forward.
  useEffect(() => {
    if (busy) return;
    if (expired) restart.current?.focus();
    else input.current?.focus();
  }, [busy, expired]);

  async function run(action: (csrfToken: string) => Promise<void>) {
    setBusy(true);
    setError(null);
    setWrong(false);
    setNotice(null);
    try {
      await action(await getCsrfToken());
    } catch (caught) {
      setError(authErrorMessage(caught));
      if (caught instanceof ApiRequestError) {
        if (caught.body?.code === "code_expired") setExpired(true);
        if (caught.body?.code === "invalid_code") setWrong(true);
        const retry = caught.body?.retry_after;
        if (retry !== undefined) setNextResend(Date.now() + retry * 1000);
      }
    } finally {
      setBusy(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (code.length !== CODE_LENGTH) {
      setError(`Введите все ${CODE_LENGTH} цифр.`);
      return;
    }
    void run(async (token) => onConfirmed(await confirmRegistration(token, code)));
  }

  function handleResend() {
    void run(async (token) => {
      const sent = await resendCode(token);
      setCode("");
      const next = Date.now() + sent.resend_after * 1000;
      setNextResend(next);
      onResent(next);
      setNotice("Отправили новый код. Старый больше не действует.");
    });
  }

  return (
    <div className="stack-16">
      <p className="body-6">
        Мы отправили код {email === null ? "на вашу почту" : `на ${email}`}. Он действует 15 минут.
      </p>
      <form className="stack-16" onSubmit={handleSubmit} noValidate>
        <CodeInput
          value={code}
          invalid={wrong}
          disabled={expired || busy}
          inputRef={input}
          onChange={(value) => {
            setCode(value);
            setError(null);
            setWrong(false);
          }}
        />
        {error === null ? null : (
          <p className="message message-error body-6" role="alert">
            <WarningCircle />
            {error}
          </p>
        )}
        {notice === null ? null : (
          <p className="body-6 muted" role="status">
            {notice}
          </p>
        )}
        <div className="actions">
          {expired ? (
            <button
              ref={restart}
              className="btn btn-primary button-md"
              type="button"
              onClick={onRestart}
            >
              Начать заново
            </button>
          ) : (
            <button className="btn btn-primary button-md" type="submit" disabled={busy}>
              {busy ? "Проверяем…" : "Подтвердить"}
            </button>
          )}
          <button className="btn btn-ghost button-md" type="button" onClick={onCancel}>
            Отмена
          </button>
        </div>
      </form>
      <div className="actions">
        {canResend ? (
        <button
          className="btn btn-secondary btn-sm button-sm"
          type="button"
          disabled={busy || expired || left > 0}
          onClick={handleResend}
        >
          {left > 0 ? `Отправить ещё раз через ${left} с` : "Отправить код ещё раз"}
        </button>
        ) : null}
        {expired ? null : (
          <button className="btn btn-ghost btn-sm button-sm" type="button" onClick={onRestart}>
            Изменить адрес
          </button>
        )}
      </div>
      <p className="caption-5 muted">
        Не пришло письмо? Проверьте «Спам». Возможно, у вас уже есть аккаунт: войдите или
        восстановите пароль.
      </p>
    </div>
  );
}

import { useState } from "react";

import { TelegramBlock, type TelegramOption } from "../components/AccountForm";
import { WarningCircle } from "../components/Icons";
import type { AccountContext } from "../types";
import { CodeStep } from "./CodeStep";
import { RegisterForm } from "./RegisterForm";
import type { PendingSignUp } from "./useEmailAuth";
import "./auth.css";

export interface RegistrationProps {
  /** False when the flag is off: only an already sent code can be finished. */
  enabled: boolean;
  runId: string | null;
  pending: PendingSignUp | null;
  getCsrfToken: () => Promise<string>;
  /** The server keeps the pending sign-up; remember it while this panel is closed. */
  onPending: (pending: PendingSignUp | null) => void;
  onDismiss: () => void;
  onRegistered: (account: AccountContext) => void;
}

export function EmailRegistration({
  runId,
  pending,
  getCsrfToken,
  onPending,
  onRegistered,
  onCancel,
  telegram,
  telegramBusy,
  telegramError,
  enabled,
}: RegistrationProps & {
  onCancel: () => void;
  telegram: TelegramOption | null;
  telegramBusy: boolean;
  telegramError: string | null;
}) {
  const [email, setEmail] = useState<string | null>(null);

  return (
    <section className="card stack-16" aria-labelledby="account-title" style={{ maxWidth: 520 }}>
      <h2 id="account-title" className="heading-5">
        {pending === null ? "Регистрация" : "Подтвердите почту"}
      </h2>
      {pending === null && telegram !== null ? (
        <>
          <TelegramBlock option={telegram} isRegister busy={telegramBusy} />
          {telegramError === null ? null : (
            <p className="message message-error body-6" role="alert">
              <WarningCircle />
              {telegramError}
            </p>
          )}
          <p className="divider caption-5">или почта и пароль</p>
        </>
      ) : null}
      {pending === null ? (
        <RegisterForm
          runId={runId}
          getCsrfToken={getCsrfToken}
          onSent={(address, resendAt) => {
            setEmail(address);
            onPending({ resendAt });
          }}
          onCancel={onCancel}
        />
      ) : (
        <CodeStep
          email={email}
          resendAt={pending.resendAt}
          canResend={enabled}
          onResent={(resendAt) => onPending({ resendAt })}
          getCsrfToken={getCsrfToken}
          onConfirmed={(account) => {
            onPending(null);
            onRegistered(account);
          }}
          onRestart={() => onPending(null)}
          onCancel={onCancel}
        />
      )}
    </section>
  );
}

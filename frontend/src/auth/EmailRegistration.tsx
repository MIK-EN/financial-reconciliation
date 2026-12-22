import { useState } from "react";

import { TelegramBlock, type TelegramOption } from "../components/AccountForm";
import type { AccountContext, PendingRegistration } from "../types";
import { CodeStep } from "./CodeStep";
import { RegisterForm } from "./RegisterForm";
import "./auth.css";

export interface RegistrationProps {
  /** False when the flag is off: only an already sent code can be finished. */
  enabled: boolean;
  runId: string | null;
  pending: PendingRegistration | null;
  getCsrfToken: () => Promise<string>;
  /** The server keeps the pending sign-up; remember it while this panel is closed. */
  onPending: (pending: PendingRegistration | null) => void;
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
}: RegistrationProps & { onCancel: () => void; telegram: TelegramOption | null }) {
  const [email, setEmail] = useState<string | null>(null);

  return (
    <section className="card stack-16" aria-labelledby="account-title" style={{ maxWidth: 520 }}>
      <h2 id="account-title" className="heading-5">
        {pending === null ? "Регистрация" : "Подтвердите почту"}
      </h2>
      {pending === null && telegram !== null ? (
        <>
          <TelegramBlock option={telegram} isRegister busy={false} />
          <p className="divider caption-5">или почта и пароль</p>
        </>
      ) : null}
      {pending === null ? (
        <RegisterForm
          runId={runId}
          getCsrfToken={getCsrfToken}
          onSent={(address, resendAt) => {
            setEmail(address);
            onPending({ resend_after: Math.ceil((resendAt - Date.now()) / 1000) });
          }}
          onCancel={onCancel}
        />
      ) : (
        <CodeStep
          email={email}
          resendAt={Date.now() + pending.resend_after * 1000}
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

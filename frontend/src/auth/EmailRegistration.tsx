import { useState } from "react";

import type { AccountContext, PendingRegistration } from "../types";
import { CodeStep } from "./CodeStep";
import { RegisterForm } from "./RegisterForm";
import "./auth.css";

export interface RegistrationProps {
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
}: RegistrationProps & { onCancel: () => void }) {
  const [email, setEmail] = useState<string | null>(null);

  return (
    <section className="card stack-16" aria-labelledby="account-title" style={{ maxWidth: 520 }}>
      <h2 id="account-title" className="heading-5">
        {pending === null ? "Регистрация" : "Подтвердите почту"}
      </h2>
      {pending === null ? (
        <RegisterForm
          runId={runId}
          getCsrfToken={getCsrfToken}
          onSent={(address, resendAt) => {
            setEmail(address);
            onPending({ resend_at: new Date(resendAt).toISOString() });
          }}
          onCancel={onCancel}
        />
      ) : (
        <CodeStep
          email={email}
          resendAt={Date.parse(pending.resend_at)}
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

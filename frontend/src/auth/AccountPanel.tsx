import { type ComponentProps, useEffect, useRef, useState } from "react";

import { AccountForm } from "../components/AccountForm";
import { EmailRegistration, type RegistrationProps } from "./EmailRegistration";
import { ForgotPassword } from "./ForgotPassword";

type FormProps = Omit<ComponentProps<typeof AccountForm>, "emailSignUp" | "onForgot">;

/**
 * The sign-in and sign-up card. Without email auth (`registration` is null) it is
 * the old username form for both.
 */
export function AccountPanel({
  registration,
  ...form
}: FormProps & { registration: RegistrationProps | null }) {
  const [signingUp, setSigningUp] = useState(false);
  const [forgot, setForgot] = useState(false);
  const wasForgot = useRef(false);

  // "Back" removes the focused button: return to the first field of the sign-in.
  useEffect(() => {
    if (!forgot && wasForgot.current) {
      document.querySelector<HTMLInputElement>('input[name="username"]')?.focus();
    }
    wasForgot.current = forgot;
  }, [forgot]);

  if (registration !== null) {
    const signUp = form.mode === "register" || signingUp;
    if (registration.pending !== null || (registration.enabled && signUp)) {
      return (
        <EmailRegistration
          {...registration}
          telegram={form.telegram}
          telegramBusy={form.busy}
          telegramError={form.error}
          onPending={(pending) => {
            // "Start again" on a restored code step returns to sign-up, not to sign-in.
            setSigningUp(true);
            registration.onPending(pending);
          }}
          onCancel={() => {
            setSigningUp(false);
            registration.onDismiss();
            form.onCancel();
          }}
        />
      );
    }
    if (registration.enabled) {
      return forgot ? (
        <ForgotPassword onBack={() => setForgot(false)} />
      ) : (
        <AccountForm
          {...form}
          emailSignUp={() => setSigningUp(true)}
          onForgot={() => setForgot(true)}
        />
      );
    }
  }
  return <AccountForm {...form} />;
}

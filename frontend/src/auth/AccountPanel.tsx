import { type ComponentProps, useState } from "react";

import { AccountForm } from "../components/AccountForm";
import { EmailRegistration, type RegistrationProps } from "./EmailRegistration";

type FormProps = Omit<ComponentProps<typeof AccountForm>, "emailSignUp">;

/**
 * The sign-in and sign-up card. Without email auth (`registration` is null) it is
 * the old username form for both.
 */
export function AccountPanel({
  registration,
  ...form
}: FormProps & { registration: RegistrationProps | null }) {
  const [signingUp, setSigningUp] = useState(false);

  if (registration !== null) {
    if (form.mode === "register" || signingUp || registration.pending !== null) {
      return (
        <EmailRegistration
          {...registration}
          onPending={(pending) => {
            // "Start again" on a restored code step returns to sign-up, not to sign-in.
            setSigningUp(true);
            registration.onPending(pending);
          }}
          onCancel={() => {
            setSigningUp(false);
            registration.onPending(null);
            form.onCancel();
          }}
        />
      );
    }
    return <AccountForm {...form} emailSignUp={() => setSigningUp(true)} />;
  }
  return <AccountForm {...form} />;
}

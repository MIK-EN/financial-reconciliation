import { AddEmail } from "../auth/AddEmail";
import { FlowShell } from "../components/FlowShell";
import type { AccountContext } from "../types";
import { CabinetNav } from "./CabinetNav";
import { MentorSection } from "./mentor/MentorSection";
import "../components/account.css";

/** The cabinet of a student or a teacher. */
export function MentorCabinet({
  account,
  busy,
  error,
  onHome,
  onLogout,
  emailAuthEnabled,
  onEmailAdded,
  onExpired,
}: {
  account: AccountContext;
  busy: boolean;
  error: string | null;
  onHome: () => void;
  onLogout: () => void;
  emailAuthEnabled: boolean;
  onEmailAdded: (email: string) => void;
  onExpired: () => void;
}) {
  return (
    <FlowShell onHome={onHome} headerAction={<CabinetNav busy={busy} onLogout={onLogout} />} busy={busy}>
      <div className="account-dashboard">
        {/* Outside the header: a failed sign-out is told on every screen of the cabinet. */}
        {error && <p role="alert">{error}</p>}
        <MentorSection
          key={account.user_id}
          userId={account.user_id}
          csrfToken={account.csrf_token}
          onExpired={onExpired}
          header={
            <>
            <p className="caption-3 muted">
              Ваш английский · {account.username ?? account.email ?? "Telegram"}
            </p>
            <h1 className="heading-3">Личный кабинет</h1>
            {emailAuthEnabled && account.email === null && (
              <AddEmail
                csrfToken={account.csrf_token}
                session={`${account.user_id}/${account.expires_at}`}
                onAdded={onEmailAdded}
                onExpired={onExpired}
              />
            )}
            </>
          }
        />
      </div>
    </FlowShell>
  );
}

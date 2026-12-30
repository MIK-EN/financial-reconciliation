import { AddEmail } from "../auth/AddEmail";
import { FlowShell } from "../components/FlowShell";
import type { AccountContext } from "../types";
import { CabinetNav } from "./CabinetNav";
import { MentorSection } from "./mentor/MentorSection";
import "../components/account.css";

/** The cabinet of a student or a teacher: lessons, boards and cards will appear here. */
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
        <p className="caption-3 muted">
          Ваш английский · {account.username ?? account.email ?? "Telegram"}
        </p>
        <h1 className="heading-3">Личный кабинет</h1>
        {error && <p role="alert">{error}</p>}
        {emailAuthEnabled && account.email === null && (
          <AddEmail
            csrfToken={account.csrf_token}
            session={`${account.user_id}/${account.expires_at}`}
            onAdded={onEmailAdded}
            onExpired={onExpired}
          />
        )}
        <MentorSection key={account.user_id} csrfToken={account.csrf_token} onExpired={onExpired} />
        <p className="body-6 muted">Здесь появятся занятия, доски и карточки.</p>
      </div>
    </FlowShell>
  );
}

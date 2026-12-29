import { useEffect, useState } from "react";
import { getAccountStats, type AccountStats } from "../account-api";
import { AddEmail } from "../auth/AddEmail";
import { ApiRequestError } from "../api";
import type { AccountContext } from "../types";
import { FlowShell } from "./FlowShell";
import { Vocabulary } from "../vocabulary/Vocabulary";
import { Textbook } from "../textbook/Textbook";
import { CabinetOverview } from "../cabinet/CabinetOverview";
import { TrainerSummary } from "../cabinet/TrainerSummary";
import "./account.css";

export function AccountDashboard({
  account,
  busy,
  error,
  onHome,
  onReview,
  onOpenArticle,
  onLogout,
  emailAuthEnabled,
  onEmailAdded,
  onExpired,
}: {
  account: AccountContext;
  busy: boolean;
  error: string | null;
  onHome: () => void;
  onReview: () => void;
  onOpenArticle: (documentId: string) => void;
  onLogout: () => void;
  emailAuthEnabled: boolean;
  onEmailAdded: (email: string) => void;
  onExpired: () => void;
}) {
  const [view, setView] = useState(() => new URLSearchParams(window.location.search).get("cards"));
  useEffect(() => {
    const restore = () => setView(new URLSearchParams(window.location.search).get("cards"));
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);
  function navigate(next: string | null) {
    const url = next === null ? "/account" : "/account?cards=" + encodeURIComponent(next);
    window.history.pushState({ screen: "account" }, "", url);
    setView(next);
    window.scrollTo(0, 0);
  }
  const [stats, setStats] = useState<AccountStats | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    void getAccountStats()
      .then((result) => {
        if (!cancelled) setStats(result);
      })
      .catch((caught: unknown) => {
        if (cancelled) return;
        if (caught instanceof ApiRequestError && caught.status === 401)
          onExpired();
        else setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [account.user_id, attempt]);
  const header = (
    <nav aria-label="Аккаунт" className="account-nav">
      <a href="/account" aria-current="page">
        Кабинет
      </a>
      <button
        className="btn btn-ghost btn-sm"
        disabled={busy}
        onClick={onLogout}
      >
        Выйти
      </button>
    </nav>
  );
  return (
    <FlowShell onHome={onHome} headerAction={header} busy={busy}>
      <div className="account-dashboard">
        {view === null && <>
        <p className="caption-3 muted">
          Ваш английский · {account.username ?? account.email ?? "Telegram"}
        </p>
        <h1 className="heading-3">Личный кабинет</h1>
        <p className="body-6 muted">Немного практики каждый день.</p>
        {error && <p role="alert">{error}</p>}
        {emailAuthEnabled && account.email === null && (
          <AddEmail
            csrfToken={account.csrf_token}
            session={`${account.user_id}/${account.expires_at}`}
            onAdded={onEmailAdded}
            onExpired={onExpired}
          />
        )}
        <CabinetOverview
          csrfToken={account.csrf_token}
          stats={stats}
          statsFailed={failed}
          onStatsRetry={() => setAttempt(attempt + 1)}
          onHome={onHome}
          onReview={onReview}
          onOpenArticle={onOpenArticle}
          onExpired={onExpired}
        />
        <TrainerSummary stats={stats} />
        <h2 className="heading-6 cabinet-presets">Готовые наборы слов</h2>
        </>}
        {view !== "textbook" && <Vocabulary userId={account.user_id} view={view} navigate={navigate} />}
        {(view === null || view === "textbook") && (
          <Textbook view={view} navigate={navigate} csrfToken={account.csrf_token} />
        )}
      </div>
    </FlowShell>
  );
}

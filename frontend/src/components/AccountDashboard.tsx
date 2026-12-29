import { useEffect, useState } from "react";
import { getAccountStats, type AccountStats } from "../account-api";
import { AddEmail } from "../auth/AddEmail";
import { ApiRequestError } from "../api";
import type { AccountContext } from "../types";
import { FlowShell } from "./FlowShell";
import { Vocabulary } from "../vocabulary/Vocabulary";
import { CabinetBank } from "../reader/Cabinet";
import { Textbook } from "../textbook/Textbook";
import { Counters } from "../cabinet/Counters";
import { Heatmap } from "../cabinet/Heatmap";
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
        <CabinetBank
          csrfToken={account.csrf_token}
          onHome={onHome}
          onReview={onReview}
          onOpenArticle={onOpenArticle}
          onExpired={onExpired}
        />
        <h2 className="heading-6 cabinet-presets">Готовые наборы слов</h2>
        </>}
        {view !== "textbook" && <Vocabulary userId={account.user_id} view={view} navigate={navigate} />}
        {(view === null || view === "textbook") && (
          <Textbook view={view} navigate={navigate} csrfToken={account.csrf_token} />
        )}
        {view === null && <>
        {failed ? (
          <div role="alert">
            <p>Не удалось загрузить статистику.</p>
            <button
              className="btn btn-secondary"
              onClick={() => setAttempt(attempt + 1)}
            >
              Повторить
            </button>
          </div>
        ) : stats === null ? (
          <p role="status">Загружаем статистику…</p>
        ) : (
          <>
            <Counters
              items={[
                { title: "Тренажёр", value: stats.trainer_solved, note: `решено · ${stats.trainer_correct} правильно` },
                { title: "Активных дней", value: stats.active_days, note: "за всё время" },
                { title: "Текущая серия", value: stats.current_streak, note: "дней подряд" },
              ]}
            />
            <Heatmap days={stats.days} />
            <a className="btn btn-primary" href="/trainer">
              Открыть тренажёр →
            </a>
          </>
        )}
        </>}
      </div>
    </FlowShell>
  );
}

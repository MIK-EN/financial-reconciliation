import { useEffect, useState } from "react";
import { getAccountStats, type AccountStats } from "../account-api";
import { AddEmail } from "../auth/AddEmail";
import { ApiRequestError } from "../api";
import type { AccountContext } from "../types";
import { FlowShell } from "./FlowShell";
import { Vocabulary } from "../vocabulary/Vocabulary";
import { CabinetBank } from "../reader/Cabinet";
import { Textbook } from "../textbook/Textbook";
import "./account.css";

const levelNames: Record<string, string> = {
  foundations: "Основы",
  basic_docs: "Базовая документация",
  confident_reading: "Уверенное чтение",
  complex_texts: "Сложные тексты",
};
const dateLabel = (date: string) =>
  new Intl.DateTimeFormat("ru", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00Z`));

export function AccountDashboard({
  account,
  busy,
  error,
  onHome,
  onStart,
  onResult,
  onContinue,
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
  onStart: () => void;
  onResult: () => void;
  onContinue?: () => void;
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
  const [tooltip, setTooltip] = useState<string | null>(null);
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
            <div className="account-stats">
              <section className="card">
                <h2 className="caption-3 muted">Сложность чтения</h2>
                {stats.selected_level ? (
                  <>
                    <p className="account-value account-level">
                      {levelNames[stats.selected_level] ?? stats.selected_level}
                    </p>
                    <button className="account-link" onClick={onResult}>
                      Посмотреть результат →
                    </button>
                  </>
                ) : (
                  <button className="account-link" onClick={onStart}>
                    Пройти подбор →
                  </button>
                )}
              </section>
              <section className="card">
                <h2 className="caption-3 muted">Тренажёр</h2>
                <p className="account-value">{stats.trainer_solved}</p>
                <p>решено · {stats.trainer_correct} правильно</p>
              </section>
              <section className="card">
                <h2 className="caption-3 muted">Активных дней</h2>
                <p className="account-value">{stats.active_days}</p>
                <p>за всё время</p>
              </section>
              <section className="card">
                <h2 className="caption-3 muted">Текущая серия</h2>
                <p className="account-value">{stats.current_streak}</p>
                <p>дней подряд</p>
              </section>
            </div>
            <section
              className="card account-activity"
              aria-labelledby="activity-title"
            >
              <h2 className="heading-6" id="activity-title">
                Активность
              </h2>
              <p className="body-6 muted">Последние <span className="account-period-desktop">26</span><span className="account-period-mobile">12</span> недель · дни по UTC</p>
              {stats.days.every((day) => day.count === 0) && (
                <p>Здесь появится ваша активность. Начните с одного задания.</p>
              )}
              <div className="account-heatmap" aria-label="Активность по дням">
                {Array.from(
                  {
                    length:
                      (new Date(
                        `${stats.days[0]?.date}T00:00:00Z`,
                      ).getUTCDay() +
                        6) %
                      7,
                  },
                  (_, i) => (
                    <span key={`pad-${i}`} />
                  ),
                )}
                {stats.days.map((day, i) => {
                  const label = `${dateLabel(day.date)}: ${day.count} действий`;
                  return (
                    <button
                      key={day.date}
                      type="button"
                      className={`account-day intensity-${Math.min(day.count, 4)} ${i < stats.days.length - 84 ? "account-older" : ""}`}
                      title={label}
                      aria-label={label}
                      onFocus={() => setTooltip(label)}
                      onMouseEnter={() => setTooltip(label)}
                      onClick={() => setTooltip(label)}
                    />
                  );
                })}
              </div>
              <p className="account-tooltip" aria-live="polite">
                {tooltip ?? "Выберите день, чтобы увидеть число действий."}
              </p>
              <div className="account-legend">
                <span>Меньше</span>
                {[0, 1, 2, 3, 4].map((n) => (
                  <span
                    key={n}
                    className={`account-day intensity-${n}`}
                    aria-hidden="true"
                  />
                ))}
                <span>Больше</span>
              </div>
              <p className="body-6 muted">
                Действия: вход, ответ в подборе сложности или тренажёре.
              </p>
            </section>
            {onContinue && (
              <button className="account-link" onClick={onContinue}>
                Продолжить текущий подбор →
              </button>
            )}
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

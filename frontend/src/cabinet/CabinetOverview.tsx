import { useState } from "react";

import type { AccountStats } from "../account-api";
import { fetchDocuments, fetchWords } from "../reader/api";
import { Articles } from "./Articles";
import { Counters } from "./Counters";
import { Heatmap } from "./Heatmap";
import { Today } from "./Today";
import { useList } from "./useList";
import { Words } from "./Words";
import "./overview.css";

/**
 * The top of the cabinet: today's review, counters, activity, words, articles.
 * Statistics and the two lists fail apart: none of them hides the others.
 */
export function CabinetOverview({
  csrfToken,
  stats,
  statsFailed,
  onStatsRetry,
  onHome,
  onReview,
  onOpenArticle,
  onExpired,
}: {
  csrfToken: string;
  stats: AccountStats | null;
  statsFailed: boolean;
  onStatsRetry: () => void;
  onHome: () => void;
  onReview: () => void;
  onOpenArticle: (id: string) => void;
  onExpired: () => void;
}) {
  const words = useList((signal) => fetchWords({}, signal));
  const documents = useList(fetchDocuments);
  const [version, setVersion] = useState(0);
  const [goneDocuments, setGoneDocuments] = useState<ReadonlySet<string>>(new Set());
  const wordCount = words.load.status === "ready" ? words.load.data.length : null;
  const articleCount = documents.load.status === "ready" ? documents.load.data.length : null;
  // Signing in already counts as a day, so a newcomer has at most one and no answers.
  const newcomer =
    wordCount === 0 && articleCount === 0 && stats !== null && stats.trainer_solved === 0 && stats.active_days <= 1;
  return (
    <>
      <Today onReview={onReview} version={version} />
      {newcomer ? (
        <div className="card cabinet-newcomer">
          <p className="title-1">Добавьте первую статью</p>
          <p className="body-6 muted">Здесь появятся счётчики слов, статей и активных дней.</p>
          <a
            className="btn btn-primary btn-sm button-sm"
            href="/"
            onClick={(event) => {
              event.preventDefault();
              onHome();
            }}
          >
            Добавить статью
          </a>
        </div>
      ) : (
        <Counters
          items={[
            { title: "Слов в банке", value: wordCount },
            { title: "Статей", value: articleCount },
            { title: "Активных дней", value: stats?.active_days ?? null },
            { title: "Дней подряд", value: stats?.current_streak ?? null },
          ]}
        />
      )}
      {statsFailed ? (
        <div role="alert">
          <p>Не удалось загрузить статистику.</p>
          <button type="button" className="btn btn-secondary" onClick={onStatsRetry}>
            Повторить
          </button>
        </div>
      ) : stats === null ? (
        <p role="status">Загружаем статистику…</p>
      ) : (
        <Heatmap days={stats.days} />
      )}
      <Words
        list={words}
        csrfToken={csrfToken}
        goneDocuments={goneDocuments}
        onWordRemoved={() => setVersion((count) => count + 1)}
        onExpired={onExpired}
      />
      <Articles
        list={documents}
        csrfToken={csrfToken}
        onHome={onHome}
        onOpen={onOpenArticle}
        onRemoved={(id) => setGoneDocuments((known) => new Set(known).add(id))}
        onExpired={onExpired}
      />
    </>
  );
}

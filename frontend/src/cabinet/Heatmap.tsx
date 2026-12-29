import { useState } from "react";

import type { AccountStats } from "../account-api";
import "./overview.css";

const dateLabel = (date: string) =>
  new Intl.DateTimeFormat("ru", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00Z`));

/**
 * The activity card: days come in through props, nothing is requested.
 * `interactive={false}` is a picture of it: no focusable cells and no line about the chosen day.
 */
export function Heatmap({
  days,
  interactive = true,
  level = 2,
}: {
  days: AccountStats["days"];
  interactive?: boolean;
  level?: 2 | 3;
}) {
  const Heading = `h${level}` as const;
  const [tooltip, setTooltip] = useState<string | null>(null);
  /** Empty cells before the first day, so that the rows are weekdays from Monday. */
  const padding = (new Date(`${days[0]?.date}T00:00:00Z`).getUTCDay() + 6) % 7;
  return (
    <section className="card account-activity" aria-labelledby="activity-title">
      <Heading className="heading-6" id="activity-title">
        Активность
      </Heading>
      <p className="body-6 muted">
        Последние <span className="account-period-desktop">26</span>
        <span className="account-period-mobile">12</span> недель · дни по UTC
      </p>
      {days.every((day) => day.count === 0) && (
        <p>Здесь появится ваша активность. Начните с одного задания.</p>
      )}
      <div
        className="account-heatmap"
        role={interactive ? "group" : "img"}
        aria-label="Активность по дням"
      >
        {Array.from({ length: padding }, (_, i) => (
          <span key={`pad-${i}`} />
        ))}
        {days.map((day, i) => {
          const label = `${dateLabel(day.date)}: ${day.count} действий`;
          const className = `account-day intensity-${Math.min(day.count, 4)} ${i < days.length - 84 ? "account-older" : ""}`;
          if (!interactive) return <i key={day.date} className={className} aria-hidden="true" />;
          return (
            <button
              key={day.date}
              type="button"
              className={className}
              title={label}
              aria-label={label}
              onFocus={() => setTooltip(label)}
              onMouseEnter={() => setTooltip(label)}
              onClick={() => setTooltip(label)}
            />
          );
        })}
      </div>
      {interactive && (
        <p className="account-tooltip" aria-live="polite">
          {tooltip ?? "Выберите день, чтобы увидеть число действий."}
        </p>
      )}
      <div className="account-legend">
        <span>Меньше</span>
        {[0, 1, 2, 3, 4].map((n) => (
          <span key={n} className={`account-day intensity-${n}`} aria-hidden="true" />
        ))}
        <span>Больше</span>
      </div>
      <p className="body-6 muted">
        Действия: вход, сохранение и повторение слов, задания тренажёра.
      </p>
    </section>
  );
}

import type { AccountStats } from "../account-api";
import "./overview.css";

/** The way to the trainer stays even without statistics; a zero is not shown. */
export function TrainerSummary({ stats }: { stats: AccountStats | null }) {
  return (
    <section className="cabinet-section" aria-labelledby="cabinet-trainer">
      <h2 id="cabinet-trainer" className="heading-6">
        Тренажёр
      </h2>
      {stats !== null && stats.trainer_solved > 0 ? (
        <p>
          <span className="account-value">{stats.trainer_solved}</span> решено · {stats.trainer_correct} правильно
        </p>
      ) : (
        <p className="body-6 muted">Задания из рабочих ситуаций.</p>
      )}
      <a className="btn btn-primary" href="/trainer">
        Открыть тренажёр →
      </a>
    </section>
  );
}

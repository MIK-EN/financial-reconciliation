import { useEffect, useRef, useState } from "react";

import { getContext, logout, ApiRequestError } from "../api";
import { getAccountProgress, saveAccountAnswer } from "../account-api";
import type { AccountContext } from "../types";
import { Question } from "./Question";
import { progressKey, readProgress, writeProgress } from "./progress";
import type { Answers, Exercise, Topic, TrainerData } from "./types";
import "./trainer.css";

export function Trainer() {
  const [data, setData] = useState<TrainerData | null>(null);
  const [account, setAccount] = useState<AccountContext | null>(null);
  const [logoutError, setLogoutError] = useState(false);
  const [answers, setAnswers] = useState<Answers>({});
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    void fetch("/api/v1/trainer", {
      signal: controller.signal,
      credentials: "omit",
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("Content unavailable");
        const result: TrainerData = await response.json();
        const context = await getContext();
        const saved = context.account
          ? await getAccountProgress(result.content.version)
          : {};
        if (!controller.signal.aborted) {
          setAccount(context.account);
          setAnswers(saved);
          setData(result);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [attempt]);
  return (
    <div className="flow trainer">
      <a className="skip-link btn btn-primary button-md" href="#trainer-main">
        Перейти к содержанию
      </a>
      <header className="flow-header" style={{ flexWrap: "wrap" }}>
        <a className="brand title-4" href="/">
          <span className="brand-mark" aria-hidden="true">
            En
          </span>
          English for Developers
        </a>
        {account && (
          <nav
            aria-label="Аккаунт"
            style={{ display: "flex", alignItems: "center", gap: 16 }}
          >
            <a href="/account" className="btn btn-ghost btn-sm button-sm">
              Кабинет
            </a>
            <button
              className="btn btn-ghost btn-sm button-sm"
              onClick={() => {
                void logout(account.csrf_token)
                  .then(() => {
                    window.location.assign("/");
                  })
                  .catch(() => setLogoutError(true));
              }}
            >
              Выйти
            </button>
          </nav>
        )}
        <a href="/" className="btn btn-ghost btn-sm button-sm">
          На главную <span aria-hidden="true">↗</span>
        </a>
      </header>
      <main id="trainer-main" className="flow-main" tabIndex={-1}>
        {logoutError && (
          <p role="alert" className="message message-error body-6">
            Не удалось выйти. Попробуйте ещё раз.
          </p>
        )}
        {data !== null ? (
          <Practice
            key={`${data.content_hash}-${account?.user_id ?? "guest"}`}
            data={data}
            account={account}
            savedAnswers={answers}
          />
        ) : failed ? (
          <div className="stack-16 trainer-intro">
            <h1 className="heading-3">Тренажёр пока недоступен</h1>
            <p role="alert" className="message message-error body-6">
              Не удалось загрузить задания. Попробуйте ещё раз.
            </p>
            <button
              className="btn btn-primary button-md"
              onClick={() => setAttempt(attempt + 1)}
            >
              Повторить загрузку
            </button>
          </div>
        ) : (
          <p role="status" className="body-3 muted">
            Загружаем задания…
          </p>
        )}
      </main>
    </div>
  );
}

function counts(topic: Topic, answers: Answers) {
  return {
    done: topic.exercises.filter((e) => answers[e.id] !== undefined).length,
    correct: topic.exercises.filter(
      (e) => answers[e.id] === e.correct_option_id,
    ).length,
  };
}

function Practice({
  data,
  account,
  savedAnswers,
}: {
  data: TrainerData;
  account: AccountContext | null;
  savedAnswers: Answers;
}) {
  const [progress, setProgress] = useState(() =>
    account ? { answers: savedAnswers, available: true } : readProgress(data),
  );
  const [active, setActive] = useState<{ topic: Topic; index: number } | null>(
    null,
  );
  const [summary, setSummary] = useState<Topic | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusTarget =
    active === null
      ? (summary?.id ?? "topics")
      : `${active.topic.id}-${active.index}`;
  useEffect(() => {
    heading.current?.focus();
  }, [focusTarget]);
  useEffect(() => {
    if (account !== null) return;
    function sync(event: StorageEvent) {
      if (event.key === progressKey(data) || event.key === null)
        setProgress(readProgress(data));
    }
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [data]);

  async function save(exercise: Exercise, selected: string, attemptId: string) {
    if (account !== null) {
      try {
        await saveAccountAnswer(account.csrf_token, {
          attempt_id: attemptId,
          content_version: data.content.version,
          exercise_id: exercise.id,
          option_id: selected,
        });
        setProgress((previous) => ({
          answers: { ...previous.answers, [exercise.id]: selected },
          available: true,
        }));
        return;
      } catch (caught) {
        if (caught instanceof ApiRequestError && caught.status === 401)
          throw new Error(
            "Сессия истекла. Войдите в аккаунт снова, чтобы сохранить ответ.",
          );
        throw new Error(
          "Не удалось сохранить ответ. Проверьте соединение и повторите попытку.",
        );
      }
    }
    // Merge the latest other-tab changes; keep in-memory answers when storage is unavailable.
    const latest = readProgress(data);
    const answers = {
      ...progress.answers,
      ...latest.answers,
      [exercise.id]: selected,
    };
    const available = writeProgress(data, answers);
    setProgress({ answers, available });
  }

  const exercise = active?.topic.exercises[active.index];
  const total = data.content.topics.reduce(
    (sum, topic) => sum + counts(topic, progress.answers).done,
    0,
  );
  return (
    <>
      {!progress.available && (
        <p role="status" className="message message-warning body-6">
          Браузер не разрешил сохранить прогресс. Можно продолжать: ответы
          останутся до перезагрузки страницы.
        </p>
      )}
      {active !== null && exercise !== undefined ? (
        <>
          <button
            className="btn btn-ghost btn-sm button-sm trainer-back"
            onClick={() => setActive(null)}
          >
            ← Все темы
          </button>
          <div className="stack-12">
            <p className="caption-3 muted">
              {active.topic.title} · {active.index + 1} из{" "}
              {active.topic.exercises.length} · {exercise.level}
            </p>
            <h1 className="heading-3" tabIndex={-1} ref={heading}>
              {exercise.title}
            </h1>
          </div>
          <Question
            key={exercise.id}
            exercise={exercise}
            onAnswer={(selected, attemptId) =>
              save(exercise, selected, attemptId)
            }
            onNext={() => {
              if (active.index + 1 < active.topic.exercises.length) {
                setActive({ ...active, index: active.index + 1 });
              } else {
                setSummary(active.topic);
                setActive(null);
              }
            }}
            last={active.index + 1 === active.topic.exercises.length}
          />
        </>
      ) : summary !== null ? (
        <div className="stack-16 trainer-intro trainer-summary">
          <span className="step-number trainer-stamp" aria-hidden="true">
            ✓
          </span>
          <p className="caption-3 muted">{summary.title}</p>
          <h1 className="heading-3" ref={heading} tabIndex={-1}>
            Небольшой шаг. Полезный навык.
          </h1>
          <p className="body-3">
            Пройдено {counts(summary, progress.answers).done} из{" "}
            {summary.exercises.length}. Правильно:{" "}
            {counts(summary, progress.answers).correct} из{" "}
            {summary.exercises.length}.
          </p>
          <p className="body-3 muted">
            Это результат последних ответов. Вернитесь к теме, чтобы закрепить
            выражения.
          </p>
          <button
            className="btn btn-primary button-md"
            onClick={() => setSummary(null)}
          >
            Выбрать тему
          </button>
        </div>
      ) : (
        <>
          <div className="stack-16 trainer-intro">
            <p className="caption-3 muted">Тренажёр · A2–B1</p>
            <h1 className="heading-2" ref={heading} tabIndex={-1}>
              Английский для
              <br />
              вашего рабочего дня.
            </h1>
            <p className="body-7 muted">
              Что сказать на дейлике? Как попросить ревью?
              <br className="trainer-wide" /> Попрактикуйтесь в знакомых
              ситуациях — по одному заданию.
            </p>
            <div className="trainer-meta caption-1 muted">
              <span>◷ 1–2 минуты на задание</span>
              <span>Без регистрации</span>
              <span>12 коротких заданий</span>
            </div>
          </div>
          <div className="trainer-section-heading">
            <h2 className="heading-5">С чего начнём?</h2>
            <p className="body-6 muted">Пройдено {total} из 12</p>
          </div>
          <div className="trainer-topics">
            {data.content.topics.map((topic, index) => {
              const result = counts(topic, progress.answers);
              return (
                <button
                  key={topic.id}
                  className="tile tile-sm trainer-topic"
                  onClick={() => {
                    const next = topic.exercises.findIndex(
                      (e) => progress.answers[e.id] === undefined,
                    );
                    setActive({ topic, index: next < 0 ? 0 : next });
                  }}
                >
                  <span className="trainer-card-top">
                    <span className="trainer-symbol" aria-hidden="true">
                      {["⌘", "◉", "↗", "{ }"][index]}
                    </span>
                    <span className="caption-4 muted" aria-hidden="true">
                      0{index + 1} ↗
                    </span>
                  </span>
                  <span className="heading-6">{topic.title}</span>
                  <span className="body-6 muted trainer-topic-description">
                    {topic.description}
                  </span>
                  <span className="caption-4 muted trainer-card-bottom">
                    Пройдено {result.done}/{topic.exercises.length} · Правильно{" "}
                    {result.correct}/{topic.exercises.length}
                    <span aria-hidden="true">
                      {result.done === topic.exercises.length ? "↻" : "→"}
                    </span>
                  </span>
                  <progress
                    value={result.done}
                    max={topic.exercises.length}
                    aria-label={`Прогресс: ${topic.title}`}
                  />
                </button>
              );
            })}
          </div>
          <p className="caption-5 muted">
            Выберите тему → прочитайте ситуацию → сравните варианты с
            объяснением.
            <br />
            {account
              ? "Прогресс сохраняется в аккаунте."
              : "Прогресс хранится в этом браузере."}{" "}
            Последний ответ заменяет предыдущий.
          </p>
        </>
      )}
    </>
  );
}

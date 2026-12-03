import { useEffect, useRef, useState } from "react";
import type { Exercise } from "./types";

export function Question({
  exercise,
  onAnswer,
  onNext,
  last,
}: {
  exercise: Exercise;
  onAnswer: (id: string, attemptId: string) => Promise<void>;
  onNext: () => void;
  last: boolean;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const attempt = useRef({ id: crypto.randomUUID(), selected: "" });
  const [checked, setChecked] = useState(false);
  const feedback = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (checked) feedback.current?.focus();
  }, [checked]);
  return (
    <div className="stack-16 trainer-question">
      <div className="card-muted stack-12">
        <p className="caption-3 muted">Рабочая ситуация</p>
        <p lang="en" className="body-7">
          {exercise.situation}
        </p>
      </div>
      <form
        className="stack-16 trainer-form"
        onSubmit={async (event) => {
          event.preventDefault();
          if (selected === null || checked || saving) return;
          if (attempt.current.selected !== selected)
            attempt.current = { id: crypto.randomUUID(), selected };
          setSaving(true);
          setError(null);
          try {
            await onAnswer(selected, attempt.current.id);
            setChecked(true);
          } catch (caught) {
            setError(
              caught instanceof Error
                ? caught.message
                : "Не удалось сохранить ответ.",
            );
          } finally {
            setSaving(false);
          }
        }}
      >
        <fieldset
          className="stack-12 trainer-options"
          disabled={checked || saving}
        >
          <legend lang="en" className="title-2">
            {exercise.prompt}
          </legend>
          {exercise.options.map((option) => (
            <label key={option.id} className="level">
              <input
                type="radio"
                name={exercise.id}
                value={option.id}
                checked={selected === option.id}
                onChange={() => setSelected(option.id)}
              />
              <span className="level-radio" aria-hidden="true" />
              <span lang="en" className="body-3">
                {option.text}
              </span>
            </label>
          ))}
        </fieldset>
        {!checked && (
          <button
            className="btn btn-primary button-md"
            disabled={selected === null || saving}
            type="submit"
          >
            Проверить ответ
          </button>
        )}
      </form>
      {error && (
        <p role="alert" className="message message-error body-6">
          {error}
        </p>
      )}
      {checked && (
        <section
          className="stack-12 trainer-feedback"
          aria-labelledby="trainer-verdict"
        >
          <h2
            id="trainer-verdict"
            className="heading-5"
            ref={feedback}
            tabIndex={-1}
          >
            {selected === exercise.correct_option_id
              ? "✓ Верно!"
              : "Попробуем разобраться"}
          </h2>
          {exercise.options.map((option) => (
            <div
              key={option.id}
              className={
                option.id === exercise.correct_option_id
                  ? "tile tile-sm trainer-explanation is-best"
                  : "tile tile-sm trainer-explanation"
              }
            >
              <p className="caption-3 muted">
                {option.id === exercise.correct_option_id
                  ? "✓ Лучший вариант"
                  : "Другой вариант"}
                {option.id === selected ? " · Ваш ответ" : ""}
              </p>
              <p lang="en" className="title-3">
                {option.text}
              </p>
              <p className="body-6 muted">{option.explanation}</p>
            </div>
          ))}
          <button
            className="btn btn-primary button-md trainer-next"
            onClick={onNext}
          >
            {last ? "Результат темы" : "Следующее задание"}{" "}
            <span aria-hidden="true">→</span>
          </button>
        </section>
      )}
    </div>
  );
}

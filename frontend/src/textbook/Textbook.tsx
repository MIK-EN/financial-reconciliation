import { useEffect, useState } from "react";

import { ArrowRight } from "../components/Icons";
import { getStudents, getTextbook, gradeCard, releaseNext, type Student, type TextbookState } from "./api";
import "../vocabulary/vocabulary.css";
import "./textbook.css";

interface TextbookProps {
  view: string | null;
  navigate: (view: string | null) => void;
  csrfToken: string;
}

function TeacherPanel({ csrfToken }: { csrfToken: string }) {
  const [students, setStudents] = useState<Student[]>([]);
  const [studentId, setStudentId] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    let active = true;
    void getStudents().then((items) => {
      if (active) setStudents(items);
    }).catch(() => {
      if (active) setMessage("Не удалось загрузить список студентов.");
    });
    return () => { active = false; };
  }, []);

  async function release() {
    const selected = students.find((student) => student.id === studentId);
    if (!selected || busy) return;
    setBusy(true);
    try {
      const result = await releaseNext(csrfToken, selected);
      setMessage(result.released_unit === null
        ? "Все юниты уже открыты."
        : `Студенту открыт Unit ${result.released_unit}.`);
      setStudents(await getStudents());
    } catch {
      setMessage("Не удалось открыть следующий юнит. Список студентов обновлён.");
      try { setStudents(await getStudents()); } catch { /* Keep the last visible list. */ }
    } finally {
      setBusy(false);
    }
  }

  const selected = students.find((student) => student.id === studentId);
  return (
    <section className="card stack-12" aria-labelledby="teacher-title">
      <h2 className="heading-5" id="teacher-title">Управление учебником</h2>
      <p className="body-6 muted">Выберите студента и откройте ему следующий юнит.</p>
      <label className="body-6" htmlFor="textbook-student">Студент</label>
      <select id="textbook-student" value={studentId} onChange={(event) => setStudentId(event.target.value)}>
        <option value="">Выберите студента</option>
        {students.map((student) => (
          <option value={student.id} key={student.id}>
            {student.username ?? student.id} · сейчас Unit {student.current_unit}
          </option>
        ))}
      </select>
      <button className="btn btn-secondary button-md" type="button" disabled={!selected || busy || selected.current_unit >= 10} onClick={() => void release()}>
        {selected ? `Открыть Unit ${selected.current_unit + 1}` : "Открыть следующий юнит"}
      </button>
      {message && <p className="body-6" role="status">{message}</p>}
    </section>
  );
}

export function Textbook({ view, navigate, csrfToken }: TextbookProps) {
  const [data, setData] = useState<TextbookState | null>(null);
  const [flipped, setFlipped] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (view !== "textbook") return;
    let active = true;
    void getTextbook().then((result) => {
      if (active) setData(result);
    }).catch(() => {
      if (active) setError("Не удалось загрузить карточки учебника.");
    });
    return () => { active = false; };
  }, [view]);

  if (view === null) {
    return (
      <button type="button" className="study-entry textbook-entry" onClick={() => navigate("textbook")}>
        <span className="stack-16">
          <span className="caption-3">Speakout B1 · 10 юнитов</span>
          <span className="heading-4">Карточки по учебнику</span>
          <span className="body-3">Изучайте слова по мере прохождения учебника и возвращайтесь к повторению.</span>
          <span className="btn btn-primary button-md">Открыть карточки <ArrowRight /></span>
        </span>
      </button>
    );
  }
  if (view !== "textbook") return null;

  const card = data?.queue[0];
  async function submit(known: boolean) {
    if (!card || busy) return;
    setBusy(true);
    setError("");
    try {
      setData(await gradeCard(csrfToken, card, known));
      setFlipped(false);
    } catch {
      setError("Не удалось сохранить ответ. Попробуйте ещё раз.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="study textbook-study">
      <button type="button" className="study-back button-sm" onClick={() => navigate(null)}>
        <ArrowRight size={16} /> В кабинет
      </button>
      <div className="stack-12">
        <h1 className="heading-3">Карточки по учебнику</h1>
        <p className="body-3 muted">Speakout B1. Новые слова и повторы из открытых юнитов.</p>
      </div>
      {error && <p className="message message-error body-6" role="alert">{error}</p>}
      {data === null ? <p className="body-6" role="status">Загрузка карточек…</p> : (
        <>
          <div className="textbook-units" aria-label="Юниты учебника">
            {data.units.map((unit) => (
              <div className={`textbook-unit ${unit.released ? "is-open" : ""}`} key={unit.number}>
                <strong>Unit {unit.number}</strong>
                <span>{unit.released ? `${unit.seen} из ${unit.total} просмотрено` : "Пока закрыт"}</span>
              </div>
            ))}
          </div>
          {data.is_teacher && <TeacherPanel csrfToken={csrfToken} />}
          {card ? (
            <div className="stack-16">
              <p className="button-md" role="status">На сегодня: {data.queue.length} · урок {card.lesson_id}</p>
              <button type="button" className="study-card textbook-card" aria-pressed={flipped} onClick={() => setFlipped(!flipped)}>
                <span className="caption-3 muted">{flipped ? "Ответ" : "Вспомните пропущенное слово или фразу"}</span>
                <span className="heading-5 textbook-card-text" lang={flipped ? undefined : "en"}>
                  {flipped ? card.answer : card.prompt}
                </span>
                <span className="button-sm muted">Перевернуть карточку</span>
              </button>
              <div className="study-grades">
                <button type="button" className="btn btn-secondary button-md" disabled={!flipped || busy} onClick={() => void submit(false)}>Ещё учу</button>
                <button type="button" className="btn btn-primary button-md" disabled={!flipped || busy} onClick={() => void submit(true)}>Знаю</button>
              </div>
            </div>
          ) : (
            <div className="card stack-12">
              <h2 className="heading-5">На сегодня карточек больше нет</h2>
              <p className="body-6 muted">Следующий повтор: {data.next_due_on ?? "после открытия нового юнита"}.</p>
            </div>
          )}
        </>
      )}
    </section>
  );
}

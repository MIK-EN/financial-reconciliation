import { useState } from "react";

export function StudentCode({ code }: { code: string }) {
  const [notice, setNotice] = useState("");

  async function copy() {
    setNotice("");
    try {
      await navigator.clipboard.writeText(code);
      setNotice("Код скопирован.");
    } catch {
      setNotice("Не удалось скопировать. Выделите код и скопируйте вручную.");
    }
  }

  return (
    <section className="card stack-16" aria-labelledby="student-code-title">
      <div className="stack-4">
        <h2 id="student-code-title" className="heading-6" tabIndex={-1}>
          Ваш код ученика
        </h2>
        <p className="body-6 muted">Отправьте этот код преподавателю</p>
      </div>
      <p className="heading-3 mentor-code">{code}</p>
      <div className="actions">
        <button className="btn btn-secondary button-md" type="button" onClick={() => void copy()}>
          Скопировать
        </button>
        <span className="body-6 muted" role="status">
          {notice}
        </span>
      </div>
    </section>
  );
}

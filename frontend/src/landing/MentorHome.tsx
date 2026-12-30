import { WarningCircle } from "../components/Icons";
import "./mentor.css";

const BLOCKS = [
  {
    title: "Быстро подключайтесь к звонку с вашим ментором",
    text: "Ссылка на занятие под рукой: не нужно искать её в переписке.",
  },
  {
    title: "Общая доска для занятий всегда под рукой",
    text: "Записи с урока остаются на месте, к ним можно вернуться в любой момент.",
  },
  {
    title: "Получайте карточки для заучивания от преподавателя",
    text: "Слова и выражения с ваших занятий, чтобы повторять их между встречами.",
  },
];

interface MentorHomeProps {
  busy: boolean;
  error: string | null;
  signedIn: boolean;
  onLogin: () => void;
  onCabinet: () => void;
}

/** The home page of a student: what the site is for and the way in. */
export function MentorHome({ busy, error, signedIn, onLogin, onCabinet }: MentorHomeProps) {
  return (
    <section id="top" className="section" aria-labelledby="hero-title">
      <div className="container mentor">
        <div className="mentor-head">
          <h1 id="hero-title" tabIndex={-1} className="heading-1 hero-title">
            Английский с&nbsp;вашим <mark className="hero-mark">ментором</mark>
          </h1>
          <p className="body-7 muted">Звонки, доска и карточки для занятий в одном месте.</p>
          {signedIn ? (
            <a
              className="btn btn-primary button-lg"
              href="/account"
              onClick={(event) => {
                event.preventDefault();
                onCabinet();
              }}
            >
              Перейти в кабинет
            </a>
          ) : (
            <button type="button" className="btn btn-primary button-lg" disabled={busy} onClick={onLogin}>
              Войти
            </button>
          )}
          {error === null ? null : (
            <p className="message message-error body-6" role="alert">
              <WarningCircle />
              {error}
            </p>
          )}
        </div>
        <ul className="mentor-blocks">
          {BLOCKS.map((block) => (
            <li key={block.title} className="card stack-8">
              <h2 className="heading-6">{block.title}</h2>
              <p className="body-6 muted">{block.text}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

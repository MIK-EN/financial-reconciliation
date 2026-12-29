import type { ReactNode } from "react";

import { WarningCircle } from "../components/Icons";
import type { Extracted } from "../reader/api";
import { ImportZone } from "../reader/ImportZone";

interface HeroProps {
  error: string | null;
  onImported: (article: Extracted) => void;
  /** «Продолжить» and «На сегодня» of a signed-in user (DR3). */
  dueLine?: ReactNode;
}

/** The first screen: what the site is for and the import form. */
export function Hero({ error, onImported, dueLine }: HeroProps) {
  return (
    <section id="top" className="section" aria-labelledby="hero-title">
      <div className="container hero">
        <div className="hero-copy">
          <h1 id="hero-title" tabIndex={-1} className="heading-1 hero-title">
            Английские статьи&nbsp;— в ваш <mark className="hero-mark">банк знаний</mark>
          </h1>
          <p className="body-7 muted">
            Добавьте ссылку, текст или файл, читайте с переводом по нажатию и сохраняйте новые
            слова. Всё накопленное остаётся с вами.
          </p>
        </div>
        <div className="stack-16">
          <ImportZone onImported={onImported} />
          {dueLine}
          {error === null ? null : (
            <p className="message message-error body-6" role="alert">
              <WarningCircle />
              {error}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

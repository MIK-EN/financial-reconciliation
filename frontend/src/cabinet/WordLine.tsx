import type { ReactNode } from "react";

import "../reader/cabinet.css";

/** Presentational row of a word: without `editor` and `actions` it has nothing focusable. */
export function WordLine({
  lemma,
  translation,
  meta,
  sentence = null,
  editor,
  actions,
}: {
  lemma: string;
  translation: string;
  meta: string;
  sentence?: string | null;
  /** Takes the place of the translation. */
  editor?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <li className="cabinet-row">
      <div className="cabinet-main">
        <p className="cabinet-lemma" lang="en">
          {lemma}
        </p>
        {editor ?? (
          <p className="body-3" lang="ru">
            {translation}
          </p>
        )}
        <p className="body-6 muted">{meta}</p>
        {sentence !== null && (
          <p className="body-6 muted cabinet-sentence" lang="en">
            {sentence}
          </p>
        )}
      </div>
      {actions}
    </li>
  );
}

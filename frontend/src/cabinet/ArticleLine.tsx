import type { ReactNode } from "react";

import "../reader/cabinet.css";

/** Presentational row of an article: the title may be plain text or a button that opens it. */
export function ArticleLine({ title, meta, actions }: { title: ReactNode; meta: string; actions?: ReactNode }) {
  return (
    <li className="cabinet-row">
      <div className="cabinet-main">
        {title}
        <p className="body-6 muted">{meta}</p>
      </div>
      {actions}
    </li>
  );
}

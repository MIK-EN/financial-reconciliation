import type { Ref } from "react";

import "./overview.css";

/** A list heading with the switch between the short list and the full one. */
export function SectionHead({
  id,
  headingRef,
  title,
  expanded,
  onToggle,
}: {
  id: string;
  headingRef: Ref<HTMLHeadingElement>;
  title: string;
  expanded: boolean;
  /** Absent when there is nothing to show. */
  onToggle?: (() => void) | undefined;
}) {
  return (
    <div className="cabinet-head">
      <h2 id={id} ref={headingRef} tabIndex={-1} className="heading-6 cabinet-heading">
        {title}
      </h2>
      {onToggle !== undefined && (
        <button type="button" className="btn btn-ghost btn-sm button-sm" aria-describedby={id} onClick={onToggle}>
          {expanded ? "Свернуть" : "Показать все"}
        </button>
      )}
    </div>
  );
}

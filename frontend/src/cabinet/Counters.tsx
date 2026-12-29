import "./overview.css";

export interface Counter {
  title: string;
  /** null: not loaded, or the request failed. */
  value: number | null;
}

/** Presentational tiles: data comes in through props, nothing is requested or focusable. */
export function Counters({ items }: { items: Counter[] }) {
  return (
    <div className="account-stats">
      {items.map((item) => (
        <div className="card" key={item.title}>
          <p className="caption-3 muted">{item.title}</p>
          <p className="account-value">{item.value ?? "—"}</p>
        </div>
      ))}
    </div>
  );
}

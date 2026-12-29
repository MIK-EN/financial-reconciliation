import "./overview.css";

export interface Counter {
  title: string;
  value: number;
  note: string;
}

/** Presentational tiles: data comes in through props, nothing is requested or focusable. */
export function Counters({ items }: { items: Counter[] }) {
  return (
    <div className="account-stats">
      {items.map((item) => (
        <section className="card" key={item.title}>
          <h2 className="caption-3 muted">{item.title}</h2>
          <p className="account-value">{item.value}</p>
          <p>{item.note}</p>
        </section>
      ))}
    </div>
  );
}

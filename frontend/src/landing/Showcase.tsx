import { ArticleLine } from "../cabinet/ArticleLine";
import { Counters } from "../cabinet/Counters";
import { Heatmap } from "../cabinet/Heatmap";
import { WordLine } from "../cabinet/WordLine";
import { EXAMPLE_ARTICLES, EXAMPLE_COUNTERS, EXAMPLE_DAYS, EXAMPLE_WORDS } from "./showcaseData";
import "./showcase.css";

/** A picture of the cabinet built from its own parts: no requests and nothing focusable. */
export function Showcase() {
  return (
    <section className="showcase" aria-labelledby="showcase-title">
      <div className="container">
        <div className="showcase-head">
          {/* The badge is part of the name: a screen reader must not take the numbers for its own. */}
          <h2 id="showcase-title" className="showcase-title heading-3">
            Ваш прогресс <span className="showcase-badge caption-3">Пример</span>
          </h2>
        </div>
        <p className="body-3 muted">Так выглядит кабинет: слова, статьи и дни, когда вы занимались.</p>
        <Counters items={EXAMPLE_COUNTERS} />
        <div className="showcase-columns">
          <Heatmap days={EXAMPLE_DAYS} interactive={false} level={3} />
          <div className="showcase-lists">
            <h3 id="showcase-words" className="heading-6">
              Мои слова
            </h3>
            <ul className="cabinet-rows" aria-labelledby="showcase-words">
              {EXAMPLE_WORDS.map((word) => (
                <WordLine key={word.lemma} {...word} />
              ))}
            </ul>
            <h3 id="showcase-articles" className="heading-6">
              Мои статьи
            </h3>
            <ul className="cabinet-rows" aria-labelledby="showcase-articles">
              {EXAMPLE_ARTICLES.map((article) => (
                <ArticleLine
                  key={article.title}
                  title={
                    <p className="title-4" lang="en">
                      {article.title}
                    </p>
                  }
                  meta={article.meta}
                />
              ))}
            </ul>
          </div>
        </div>
      </div>
    </section>
  );
}

import { useRef, useState } from "react";

import { Counters } from "../cabinet/Counters";
import { useSceneClock } from "./useSceneClock";
import "../reader/reader.css";
import "./how.css";

/** The frames in order: a pasted link, the text, a pressed word, its translation, the saved word. */
const FRAMES = ["link", "text", "tap", "translation", "saved"] as const;
/** How long each frame stays, in ms: a 10 s cycle. */
const DURATIONS = [1800, 2000, 1500, 2200, 2500];
/** The example bank of «Ваш прогресс» after the word of the scene is saved. */
const BANK = 128;

/** A part keeps its place in every frame and only shows up in its own ones. */
const part = (shown: boolean) => (shown ? "how-part" : "how-part is-off");

/** «Как это работает»: an animation built from the site's own elements, with no requests. */
export function HowItWorks() {
  const scene = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);
  const { frame, playing, reduced } = useSceneClock(scene, DURATIONS, paused);
  const saved = frame >= 4;
  const word = ["reader-word", frame >= 2 && !saved && "is-open", saved && "is-saved"].filter(Boolean).join(" ");

  return (
    <section className="how" aria-labelledby="how-title">
      <div className="container">
        <div className="how-head">
          <h2 id="how-title" className="heading-3">
            Как это работает
          </h2>
          {reduced ? null : (
            <button type="button" className="btn btn-secondary btn-sm button-sm" onClick={() => setPaused(!paused)}>
              {paused ? "Продолжить" : "Пауза"}
            </button>
          )}
        </div>
        {/* The one text description of the scene: the frames themselves are not read out. */}
        <p className="body-3 muted">
          Вставьте ссылку — появится текст. Нажмите на слово, чтобы увидеть перевод, и сохраните его:
          счётчик слов в банке вырастет.
        </p>
        <div
          ref={scene}
          className="how-scene card-muted"
          data-frame={FRAMES[frame]}
          data-playing={playing}
          aria-hidden="true"
          inert
        >
          <div className="how-reading">
            <div className="how-import">
              <span className="how-link input body-6">https://example.com/a-walk-in-the-old-city</span>
              <span className="btn btn-primary btn-sm button-sm">Начать чтение</span>
            </div>
            <div className="how-article">
              <div className={`how-article-body ${part(frame >= 1)}`} lang="en">
                <p className="heading-6">A walk in the old city</p>
                <p className="body-7">
                  We like to <span className={word}>wander</span> through narrow streets early in the morning,
                  when the shops are still closed.
                </p>
              </div>
              <div className={`how-popup ${part(frame >= 3)}`}>
                <p>
                  <span className="title-2" lang="en">wander</span>
                  <span className="body-3"> — бродить</span>
                </p>
                <div className="how-save button-sm">
                  <span className={`btn btn-marker btn-sm ${part(!saved)}`}>Сохранить в словарь</span>
                  <span className={`how-saved ${part(saved)}`}>✓ Сохранено</span>
                </div>
              </div>
            </div>
          </div>
          <Counters items={[{ title: "Слов в банке", value: saved ? BANK : BANK - 1 }]} />
        </div>
      </div>
    </section>
  );
}

/** Made-up data of the progress example on the home page: nothing here comes from the server. */

/** Actions per day: an uneven but repeatable half a year. */
const LEVELS = [0, 0, 0, 1, 1, 2, 3, 4];
/** A day off and then five days in a row, as the «Дней подряд» tile says. */
const TAIL = [0, 2, 1, 3, 1, 2];
/** A Monday: the 26 weeks start on a full column of the heatmap. */
const FIRST_DAY = Date.UTC(2026, 5, 29);

export const EXAMPLE_DAYS = Array.from({ length: 182 }, (_, i) => ({
  date: new Date(FIRST_DAY + i * 86_400_000).toISOString().slice(0, 10),
  count: TAIL[i - (182 - TAIL.length)] ?? LEVELS[Math.floor(Math.abs(Math.sin(i + 1)) * 10_000) % LEVELS.length] ?? 0,
}));

export const EXAMPLE_COUNTERS = [
  { title: "Слов в банке", value: 128 },
  { title: "Статей", value: 14 },
  { title: "Активных дней", value: EXAMPLE_DAYS.filter((day) => day.count > 0).length },
  { title: "Дней подряд", value: 5 },
];

export const EXAMPLE_WORDS = [
  { lemma: "harbour", translation: "гавань", meta: "A town by the sea · повторить сегодня" },
  { lemma: "recipe", translation: "рецепт", meta: "Bread at home · повтор завтра" },
  { lemma: "wander", translation: "бродить", meta: "A walk in the old city · повтор через 4 дн" },
];

export const EXAMPLE_ARTICLES = [
  { title: "A walk in the old city", meta: "example.com · 640 слов · 24 дек. 2026 г." },
  { title: "Bread at home", meta: "Вставленный текст · 410 слов · 19 дек. 2026 г." },
];

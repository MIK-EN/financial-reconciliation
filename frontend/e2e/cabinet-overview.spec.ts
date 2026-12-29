import { expect, type Locator, type Page, test } from "@playwright/test";

const ACCOUNT = {
  user_id: "00000000-0000-4000-8000-000000000002",
  username: "overview_e2e",
  csrf_token: "e2e-account-csrf",
  current_run_id: null,
  expires_at: "2030-01-01T00:00:00Z",
};
const DAY = 86_400_000;

const word = (n: number, savedDaysAgo: number, interval = 0) => ({
  id: `w${n}`,
  lemma: `lemma${n}`,
  translation: `перевод ${n}`,
  ease: 2.5,
  interval_days: interval,
  repetitions: 0,
  review_count: 0,
  due_at: new Date(Date.now() + interval * DAY).toISOString(),
  created_at: new Date(Date.now() - savedDaysAgo * DAY).toISOString(),
  next_intervals: { 1: { minutes: 1 }, 2: { days: 1 }, 3: { days: 3 }, 4: { days: 6 } },
  sentence: `Sentence ${n}.`,
  document_id: null,
  document_title: "Notes",
});
const doc = (n: number) => ({
  id: `00000000-0000-4000-8000-0000000000b${n}`,
  title: `Article ${n}`,
  source_url: null,
  word_count: 12,
  last_paragraph: 0,
  created_at: `2026-12-${20 - n}T10:00:00Z`,
});

const stats = {
  trainer_solved: 4,
  trainer_correct: 3,
  active_days: 9,
  current_streak: 2,
  days: Array.from({ length: 182 }, (_, i) => ({
    date: new Date(Date.UTC(2026, 5, 1) + i * DAY).toISOString().slice(0, 10),
    count: i % 5,
  })),
};

async function mock(
  page: Page,
  {
    words = [] as object[],
    documents = [] as object[],
    account = stats as object,
    failStats = () => false,
    failLists = () => false,
  },
) {
  const boom = { status: 500, json: { code: "boom", message: "boom" } };
  await page.route("**/api/v1/context", (route) =>
    route.fulfill({
      json: { anonymous_session_id: null, csrf_token: null, saved_run_ids: [], anonymous_run_id: null, account: ACCOUNT },
    }),
  );
  await page.route("**/api/v1/account/stats", (route) => route.fulfill(failStats() ? boom : { json: account }));
  await page.route("**/api/v1/reader/words**", (route) => route.fulfill(failLists() ? boom : { json: words }));
  await page.route("**/api/v1/reader/documents", (route) => route.fulfill(failLists() ? boom : { json: documents }));
}

const region = (page: Page, name: RegExp): Locator => page.getByRole("region", { name });
const words = (page: Page) => region(page, /^Мои слова/);
const articles = (page: Page) => region(page, /^Мои статьи/);
/** The value of the tile with this title. */
const counter = (page: Page, title: string) =>
  page.locator(".account-stats .card", { has: page.getByText(title, { exact: true }) }).locator(".account-value");

test("counters, the activity, five latest words and three articles; «Показать все» opens the full lists", async ({
  page,
}) => {
  // Sent in review order, as the server does: the latest are not the first ones.
  const list = [word(1, 30), word(2, 20), word(3, 6), word(4, 5), word(5, 4), word(6, 3), word(7, 1), word(8, 40, 6)];
  await mock(page, { words: list, documents: [doc(1), doc(2), doc(3), doc(4)] });
  await page.goto("/account");

  await expect(counter(page, "Слов в банке")).toHaveText("8");
  await expect(counter(page, "Статей")).toHaveText("4");
  await expect(counter(page, "Активных дней")).toHaveText("9");
  await expect(counter(page, "Дней подряд")).toHaveText("2");
  await expect(page.locator("main h2")).toHaveText([
    "На сегодня",
    "Активность",
    "Мои слова · 8",
    "Мои статьи",
    "Тренажёр",
    "Готовые наборы слов",
  ]);
  await expect(page.getByText("Действия: вход, сохранение и повторение слов, задания тренажёра.")).toBeVisible();
  await expect(region(page, /^Тренажёр$/)).toContainText("4 решено · 3 правильно");

  await expect(words(page).locator(".cabinet-lemma")).toHaveText(["lemma7", "lemma6", "lemma5", "lemma4", "lemma3"]);
  await expect(words(page).getByRole("listitem").getByRole("button")).toHaveCount(0);
  await expect(words(page).getByLabel("Поиск по словам")).toHaveCount(0);
  await expect(articles(page).getByRole("listitem")).toHaveCount(3);
  await expect(articles(page).getByRole("button", { name: /^Удалить статью/ })).toHaveCount(0);

  const all = words(page).getByRole("button", { name: "Показать все" });
  await all.click();
  await expect(words(page).getByRole("listitem")).toHaveCount(8);
  await expect(words(page).getByLabel("Поиск по словам")).toBeVisible();
  await expect(words(page).getByRole("button", { name: "Изменить перевод: lemma1" })).toBeVisible();
  const less = words(page).getByRole("button", { name: "Свернуть" });
  await expect(less).toBeFocused();
  await less.click();
  await expect(words(page).getByRole("listitem")).toHaveCount(5);

  await articles(page).getByRole("button", { name: "Показать все" }).click();
  await expect(articles(page).getByRole("listitem")).toHaveCount(4);
  await expect(articles(page).getByRole("button", { name: "Удалить статью Article 4" })).toBeVisible();
});

test("a new user is asked to add the first article instead of seeing zeros", async ({ page }) => {
  await mock(page, { account: { ...stats, trainer_solved: 0, trainer_correct: 0, active_days: 1, current_streak: 1 } });
  await page.goto("/account");
  await expect(page.getByText("Добавьте первую статью", { exact: true })).toBeVisible();
  await expect(page.getByText("Слов в банке")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Показать все" })).toHaveCount(0);
  await page.getByRole("link", { name: "Добавить статью" }).click();
  await expect(page).toHaveURL(/\/$/);
});

test("a user with only trainer days keeps the streak instead of the newcomer hint", async ({ page }) => {
  await mock(page, {});
  await page.goto("/account");
  await expect(counter(page, "Дней подряд")).toHaveText("2");
  await expect(page.getByText("Добавьте первую статью", { exact: true })).toHaveCount(0);
});

test("folding the words during a failing save keeps the draft and the error", async ({ page }) => {
  await mock(page, { words: [word(1, 1)] });
  let answer = () => {};
  const held = new Promise<void>((done) => (answer = done));
  await page.route("**/api/v1/reader/words/w1", async (route) => {
    await held;
    await route.fulfill({ status: 500, json: { code: "boom", message: "boom" } });
  });
  await page.goto("/account");

  await words(page).getByRole("button", { name: "Показать все" }).click();
  await words(page).getByRole("button", { name: "Изменить перевод: lemma1" }).click();
  await words(page).getByRole("textbox").fill("новый перевод");
  await words(page).getByRole("textbox").press("Enter");
  await words(page).getByRole("button", { name: "Свернуть" }).click();
  await expect(words(page).getByRole("textbox")).toHaveCount(0);
  answer();
  await words(page).getByRole("button", { name: "Показать все" }).click();

  await expect(words(page).getByRole("textbox")).toHaveValue("новый перевод");
  await expect(words(page).getByRole("alert")).toBeVisible();
});

test("failed statistics do not hide the words and articles; the retry brings them back", async ({ page }) => {
  let fail = true;
  await mock(page, { words: [word(1, 1)], documents: [doc(1)], failStats: () => fail });
  await page.goto("/account");
  await expect(page.getByRole("alert")).toContainText("Не удалось загрузить статистику");
  await expect(words(page).getByText("lemma1", { exact: true })).toBeVisible();
  await expect(articles(page).getByText("Article 1")).toBeVisible();
  await expect(counter(page, "Слов в банке")).toHaveText("1");
  await expect(counter(page, "Активных дней")).toHaveText("—");
  await expect(page.getByRole("link", { name: "Открыть тренажёр" })).toBeVisible();
  fail = false;
  await page.getByRole("alert").getByRole("button", { name: "Повторить" }).click();
  await expect(counter(page, "Активных дней")).toHaveText("9");
  await expect(page.getByRole("heading", { name: "Активность" })).toBeVisible();
});

test("failed lists do not hide the statistics", async ({ page }) => {
  await mock(page, { failLists: () => true });
  await page.goto("/account");
  await expect(words(page).getByRole("alert")).toContainText("Не удалось загрузить слова");
  await expect(articles(page).getByRole("alert")).toContainText("Не удалось загрузить статьи");
  await expect(counter(page, "Слов в банке")).toHaveText("—");
  await expect(counter(page, "Статей")).toHaveText("—");
  await expect(counter(page, "Дней подряд")).toHaveText("2");
  await expect(page.getByRole("heading", { name: "Активность" })).toBeVisible();
  await expect(page.getByText("Добавьте первую статью", { exact: true })).toHaveCount(0);
});

for (const [name, size] of Object.entries({ desktop: { width: 1440, height: 900 }, phone: { width: 375, height: 812 } })) {
  test(`the overview does not scroll sideways, ${name}`, async ({ page }) => {
    await page.setViewportSize(size);
    await mock(page, {
      words: [word(1, 1), word(2, 2), word(3, 3)],
      documents: [doc(1), doc(2)],
    });
    await page.goto("/account");
    await expect(counter(page, "Статей")).toHaveText("2");
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(size.width);
  });
}

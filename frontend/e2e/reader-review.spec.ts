import { expect, type Locator, type Page, type Route, test } from "@playwright/test";

declare const process: { env: Record<string, string | undefined> };

import { splitSentence } from "../src/reader/cards";

const ORIGIN = `http://127.0.0.1:${process.env.E2E_FRONTEND_PORT ?? "5173"}`;
const PASSWORD = "correct horse 123";
const CSRF = "e2e-account-csrf";
const ACCOUNT = {
  user_id: "00000000-0000-4000-8000-000000000001",
  username: "review_e2e",
  csrf_token: CSRF,
  current_run_id: null,
  expires_at: "2030-01-01T00:00:00Z",
};

const heading = (page: Page): Locator => page.getByRole("heading", { name: "Повторение" });
const show = (page: Page): Locator => page.getByRole("button", { name: "Показать" });
const rate = (page: Page, name: string): Locator =>
  page.getByRole("group", { name: "Оценка" }).getByRole("button", { name: new RegExp(`^${name}`) });
const reviewButton = (page: Page): Locator => page.getByRole("button", { name: "Повторить", exact: true });
/** After an answer arrived the page still renders it: two frames later "absent" means absent for good. */
const settle = (page: Page) =>
  page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
const isReviewPost = (url: string, method: string) => method === "POST" && /\/words\/[^/]+\/review$/.test(url);

interface MockWord {
  id: string;
  lemma: string;
  translation: string;
  sentence?: string;
  title?: string;
  repetitions?: number;
  reviewCount?: number;
  dueAt?: string;
  /** What the server says each rating schedules; a new card by default. */
  intervals?: Record<string, { days: number } | { minutes: number }>;
}

const wordJson = (word: MockWord) => ({
  id: word.id,
  lemma: word.lemma,
  translation: word.translation,
  ease: 2.5,
  interval_days: 0,
  repetitions: word.repetitions ?? 0,
  review_count: word.reviewCount ?? 0,
  due_at: word.dueAt ?? new Date().toISOString(),
  next_intervals: word.intervals ?? { 1: { minutes: 1 }, 2: { days: 1 }, 3: { days: 3 }, 4: { days: 6 } },
  sentence: word.sentence ?? `We ${word.lemma} it.`,
  document_id: "00000000-0000-4000-8000-0000000000d1",
  document_title: word.title ?? "Release notes",
});

const DEPLOY: MockWord = {
  id: "w1",
  lemma: "deploy",
  translation: "развёртывать",
  sentence: "We deployed the service today.",
  title: "Deploy notes",
};
// A word rated before: the request must carry its review_count (the guard against a double rating).
const BRANCH: MockWord = {
  id: "w2",
  lemma: "branch",
  translation: "ветка",
  sentence: "Merge the branch.",
  reviewCount: 4,
};

interface Mock {
  /** Bodies of the review requests, in order. */
  reviews: { id: string; body: Record<string, unknown> }[];
  /** Query strings of GET /words. */
  lists: string[];
}

interface MockOptions {
  due: MockWord[];
  /** What GET /words without `due` returns; defaults to `due`. */
  all?: MockWord[];
  signedIn?: boolean;
  /** `ok()` is the server's normal answer to this rating. */
  review?: (route: Route, attempt: number, ok: () => unknown) => Promise<void> | void;
  list?: (route: Route, attempt: number) => Promise<void> | void;
}

async function mockReview(page: Page, options: MockOptions): Promise<Mock> {
  const mock: Mock = { reviews: [], lists: [] };
  if (options.signedIn !== false) {
    await page.route("**/api/v1/context", (route) =>
      route.fulfill({
        json: {
          anonymous_session_id: null,
          csrf_token: null,
          saved_run_ids: [],
          anonymous_run_id: null,
          account: ACCOUNT,
        },
      }),
    );
  }
  let listAttempt = 0;
  await page.route(
    (url) => url.pathname === "/api/v1/reader/words",
    async (route) => {
      const url = new URL(route.request().url());
      mock.lists.push(url.search);
      listAttempt += 1;
      if (options.list !== undefined) return options.list(route, listAttempt);
      const due = url.searchParams.get("due") === "today";
      const found = due ? options.due : (options.all ?? options.due);
      return route.fulfill({ json: found.map(wordJson) });
    },
  );
  /** What the server answers to a rating: the word with one more review (and no repetitions after "Не вспомнил"). */
  const known = [...options.due, ...(options.all ?? [])];
  const reviewed = (route: Route) => {
    const id = new URL(route.request().url()).pathname.split("/").slice(-2)[0];
    const body = route.request().postDataJSON() as { rating: number; expected_review_count: number };
    const word = known.find((candidate) => candidate.id === id) ?? { id: id ?? "w", lemma: "x", translation: "x" };
    return wordJson({ ...word, reviewCount: body.expected_review_count + 1, repetitions: body.rating === 1 ? 0 : 1 });
  };
  let attempt = 0;
  await page.route(
    (url) => /\/words\/[^/]+\/review$/.test(url.pathname),
    async (route) => {
      attempt += 1;
      mock.reviews.push({
        id: new URL(route.request().url()).pathname.split("/").slice(-2)[0] ?? "",
        body: route.request().postDataJSON(),
      });
      if (options.review !== undefined) return options.review(route, attempt, () => reviewed(route));
      return route.fulfill({ json: reviewed(route) });
    },
  );
  return mock;
}

/** Home → the due line → the review screen, with the mouse. */
async function openReview(page: Page, card = true) {
  await page.goto("/");
  await page.getByRole("button", { name: "Повторить", exact: true }).click();
  await expect(heading(page)).toBeVisible();
  // Keys pressed while the words load would be lost: wait for the first card.
  if (card) await expect(page.locator(".review-lemma")).toBeVisible();
}

test("the review is driven by the keyboard alone: Tab to the due line, Space shows, 1-4 rate", async ({ page }) => {
  const mock = await mockReview(page, { due: [DEPLOY, BRANCH] });
  await page.goto("/");
  await expect(page.getByText("На сегодня: 2")).toBeVisible();
  // Tab until the due line's button, whatever the page holds before it.
  for (let step = 0; step < 60; step += 1) {
    if (await reviewButton(page).evaluate((button) => button === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(reviewButton(page)).toBeFocused();
  await page.keyboard.press("Enter");

  await expect(heading(page)).toBeFocused();
  await expect(page.getByText("1 из 2", { exact: true })).toBeVisible();
  await expect(page.locator(".review-lemma")).toHaveText("deploy");
  await expect(rate(page, "Вспомнил")).toHaveCount(0);
  // Esc closes nothing here.
  await page.keyboard.press("Escape");
  await expect(heading(page)).toBeVisible();

  // A rating key before the back is shown rates nothing.
  await page.keyboard.press("3");
  await expect(show(page)).toBeVisible();
  expect(mock.reviews).toEqual([]);
  await page.keyboard.press("Space");
  await expect(page.locator("p[lang='ru']", { hasText: "развёртывать" })).toBeVisible();
  await expect(rate(page, "Вспомнил")).toBeVisible();
  await page.keyboard.press("4");
  await expect(page.getByText("2 из 2", { exact: true })).toBeVisible();
  await expect(page.locator(".review-lemma")).toHaveText("branch");
  // The flow keeps its focus: the card, not the page.
  await expect(page.locator(".review-card")).toBeFocused();
  await page.keyboard.press("Space");
  await page.keyboard.press("1");

  // «Не вспомнил» puts the card at the end of this session, with the state the server now holds.
  await expect(page.getByText("3 из 3", { exact: true })).toBeVisible();
  await expect(page.locator(".review-lemma")).toHaveText("branch");
  await page.keyboard.press("Space");
  await page.keyboard.press("3");

  await expect(page.getByText("Повторено 2 слова · Следующие повторения запланированы")).toBeVisible();
  await expect(heading(page)).toBeFocused();
  expect(mock.reviews.map((review) => review.body)).toEqual([
    { rating: 4, expected_review_count: 0 },
    { rating: 1, expected_review_count: 4 },
    { rating: 3, expected_review_count: 5 },
  ]);
  expect(mock.reviews.map((review) => review.id)).toEqual(["w1", "w2", "w2"]);
});

test("the back shows the translation, the sentence with the word under a marker and the article", async ({ page }) => {
  await mockReview(page, { due: [DEPLOY, { id: "w3", lemma: "apply", translation: "применять", sentence: "It applied twice." }] });
  await openReview(page);
  await expect(page.locator("mark")).toHaveCount(0);
  await show(page).click();
  await expect(page.locator("p[lang='ru']", { hasText: "развёртывать" })).toBeVisible();
  await expect(page.locator("mark.review-mark")).toHaveText("deployed");
  await expect(page.locator(".review-sentence")).toHaveText("We deployed the service today.");
  await expect(page.getByText("Deploy notes")).toBeVisible();
  // The marker is the page variable, whatever its value.
  const marker = await page.evaluate(() => {
    const probe = document.createElement("i");
    probe.style.background = "var(--marker)";
    document.body.append(probe);
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  });
  await expect(page.locator("mark.review-mark")).toHaveCSS("background-color", marker);
  // The live region names the translation when the back opens.
  await expect(page.locator("[aria-live='polite']")).toHaveText("Перевод: развёртывать");
  await rate(page, "Легко").click();
  await show(page).click();
  // The stem fallback: apply → applied.
  await expect(page.locator("mark.review-mark")).toHaveText("applied");
});

test("four equal buttons labelled with what the server schedules for each card", async ({ page }) => {
  await mockReview(page, {
    due: [
      DEPLOY,
      {
        id: "w9",
        lemma: "branch",
        translation: "ветка",
        repetitions: 2,
        intervals: { 1: { minutes: 1 }, 2: { days: 12 }, 3: { days: 25 }, 4: { minutes: 90 } },
      },
    ],
  });
  await openReview(page);
  await show(page).click();
  const labels = async () =>
    (await page.getByRole("group", { name: "Оценка" }).getByRole("button").allInnerTexts()).map((text) =>
      text.replace(/\s+/g, " "),
    );
  expect(await labels()).toEqual(["Не вспомнил <1 мин", "С трудом 1 дн", "Вспомнил 3 дн", "Легко 6 дн"]);
  const widths = await page.getByRole("group", { name: "Оценка" }).getByRole("button").evaluateAll((items) =>
    items.map((item) => item.getBoundingClientRect().width),
  );
  expect(new Set(widths.map(Math.round)).size).toBe(1);
  await page.keyboard.press("3");
  await expect(page.getByText("2 из 2", { exact: true })).toBeVisible();
  await show(page).click();
  expect(await labels()).toEqual(["Не вспомнил <1 мин", "С трудом 12 дн", "Вспомнил 25 дн", "Легко 90 мин"]);
});

test("on a phone the four buttons are 2x2 and the page does not scroll sideways", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await mockReview(page, { due: [{ ...DEPLOY, lemma: "internationalization", sentence: "Add internationalization to the service." }] });
  await openReview(page);
  await show(page).click();
  const boxes = await page.getByRole("group", { name: "Оценка" }).getByRole("button").evaluateAll((items) =>
    items.map((item) => {
      const { x, y, width, height } = item.getBoundingClientRect();
      return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
    }),
  );
  const [first, second, third, fourth] = boxes;
  expect(first?.y).toBe(second?.y);
  expect(third?.y).toBe(fourth?.y);
  expect(third?.y ?? 0).toBeGreaterThan((first?.y ?? 0) + (first?.height ?? 0) - 1);
  expect(first?.x).toBe(third?.x);
  expect(second?.x).toBe(fourth?.x);
  expect(new Set(boxes.map((box) => box.width)).size).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("nothing saved yet: an invitation and a link home", async ({ page }) => {
  await mockReview(page, { due: [{ ...DEPLOY }] });
  await page.goto("/");
  await expect(page.getByText("На сегодня: 1")).toBeVisible();
  await page.unroute("**/api/v1/context"); // keep the sign-in; only the words differ
  await page.route(
    (url) => url.pathname === "/api/v1/reader/words",
    (route) => route.fulfill({ json: [] }),
  );
  await reviewButton(page).click();
  await expect(page.getByText("Здесь появятся слова из ваших статей")).toBeVisible();
  await page.getByRole("link", { name: "Прочитать статью" }).click();
  await expect(page.getByRole("heading", { name: /Читайте документацию/ })).toBeVisible();
});

test("nothing is due: «На сегодня всё» and the number of words that wait for their time", async ({ page }) => {
  const hour = new Date(Date.now() + 3_600_000);
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const later = new Date(tomorrow);
  later.setDate(later.getDate() + 5);
  const past = new Date(Date.now() - 3_600_000);
  const mock = await mockReview(page, { due: [DEPLOY] });
  await page.goto("/");
  await expect(page.getByText("На сегодня: 1")).toBeVisible();
  // The word was rated elsewhere: three words wait (in an hour, tomorrow, in five days), one is already past.
  await page.route(
    (url) => url.pathname === "/api/v1/reader/words",
    (route) => {
      const due = new URL(route.request().url()).searchParams.get("due") === "today";
      return route.fulfill({
        json: due
          ? []
          : [
              wordJson({ ...DEPLOY, dueAt: hour.toISOString() }),
              wordJson({ ...BRANCH, dueAt: tomorrow.toISOString() }),
              wordJson({ id: "w5", lemma: "merge", translation: "слить", dueAt: later.toISOString() }),
              wordJson({ id: "w6", lemma: "fork", translation: "ответвление", dueAt: past.toISOString() }),
            ],
      });
    },
  );
  await reviewButton(page).click();
  await expect(page.getByText("На сегодня всё. Дальше — 3 слова")).toBeVisible();
  expect(mock.reviews).toEqual([]);
});

test("nothing is due and nothing waits: just «На сегодня всё.»", async ({ page }) => {
  await mockReview(page, { due: [DEPLOY] });
  await page.goto("/");
  await expect(page.getByText("На сегодня: 1")).toBeVisible();
  await page.route(
    (url) => url.pathname === "/api/v1/reader/words",
    (route) => {
      const due = new URL(route.request().url()).searchParams.get("due") === "today";
      return route.fulfill({ json: due ? [] : [wordJson({ ...DEPLOY, dueAt: new Date(Date.now() - 1000).toISOString() })] });
    },
  );
  await reviewButton(page).click();
  await expect(page.getByRole("status").filter({ hasText: "На сегодня всё" })).toHaveText("На сегодня всё.");
});

test("the live region is in the page while the words load, so the first card is announced", async ({ page }) => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await mockReview(page, {
    due: [DEPLOY],
  });
  await page.goto("/");
  await expect(page.getByText("На сегодня: 1")).toBeVisible();
  await page.route(
    (url) => url.pathname === "/api/v1/reader/words",
    async (route) => {
      await gate;
      await route.fulfill({ json: [wordJson(DEPLOY)] });
    },
  );
  await reviewButton(page).click();
  await expect(page.getByRole("status")).toHaveText("Загружаем слова…");
  await expect(page.locator("[aria-live='polite']")).toHaveCount(1);
  release();
  await expect(page.locator("[aria-live='polite']")).toHaveText("Слово 1 из 1: deploy");
});

test("the due words fail to load: «Не удалось загрузить слова · Повторить»", async ({ page }) => {
  let failing = false;
  await mockReview(page, {
    due: [DEPLOY],
    list: (route) =>
      failing
        ? route.fulfill({ status: 500, json: { code: "boom", message: "boom" } })
        : route.fulfill({ json: [wordJson(DEPLOY)] }),
  });
  await page.goto("/");
  await expect(page.getByText("На сегодня: 1")).toBeVisible();
  failing = true;
  await reviewButton(page).click();
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("Не удалось загрузить слова");
  failing = false;
  await alert.getByRole("button", { name: "Повторить" }).click();
  await expect(page.locator(".review-lemma")).toHaveText("deploy");
});

test("a failed rating keeps the card and «Повторить» sends the same rating; a 409 goes on quietly", async ({ page }) => {
  const mock = await mockReview(page, {
    due: [DEPLOY, BRANCH],
    review: (route, attempt, ok) =>
      attempt === 1
        ? route.fulfill({ status: 500, json: { code: "boom", message: "boom" } })
        : attempt === 3
          ? route.fulfill({ status: 409, json: { code: "stale_review", message: "stale" } })
          : route.fulfill({ json: ok() }),
  });
  await openReview(page);
  await show(page).click();
  await rate(page, "С трудом").click();

  const alert = page.getByRole("alert");
  await expect(alert).toContainText("Не сохранилось");
  await expect(page.locator(".review-lemma")).toHaveText("deploy");
  await expect(rate(page, "Вспомнил")).toHaveAttribute("aria-disabled", "false");
  await alert.getByRole("button", { name: "Повторить" }).click();
  await expect(page.locator(".review-lemma")).toHaveText("branch");
  await expect(page.getByRole("alert")).toHaveCount(0);

  await page.keyboard.press("Space");
  await page.keyboard.press("2");
  // 409: the word was rated elsewhere: no message, the flow goes on, and the word is not counted.
  await expect(page.getByText("Повторено 1 слово · Следующие повторения запланированы")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(mock.reviews.map((review) => review.body.rating)).toEqual([2, 2, 2]);
});

test("a double press rates once: the buttons are aria-disabled while the request runs", async ({ page }) => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const mock = await mockReview(page, {
    due: [DEPLOY, BRANCH],
    review: async (route, _attempt, ok) => {
      await gate;
      await route.fulfill({ json: ok() });
    },
  });
  await openReview(page);
  await page.keyboard.press("Space");
  await page.keyboard.press("3");
  await page.keyboard.press("3");
  // A click on an aria-disabled button is ignored by the screen as well as by the key handler.
  await rate(page, "Вспомнил").click({ force: true });
  await expect(rate(page, "Вспомнил")).toHaveAttribute("aria-disabled", "true");
  await expect(rate(page, "Легко")).toHaveAttribute("aria-disabled", "true");
  expect(mock.reviews).toHaveLength(1);
  release();
  await expect(page.getByText("2 из 2", { exact: true })).toBeVisible();
  expect(mock.reviews).toHaveLength(1);
  // The second card is fresh: the extra presses did not rate it.
  await expect(show(page)).toBeVisible();
});

test("the due line shows only to a signed-in user with something due", async ({ page }) => {
  // Words are due for the mocked user, but a guest has no session: the line must not even ask.
  await mockReview(page, { due: [DEPLOY], signedIn: false });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: /Читайте документацию/ })).toBeVisible();
  await expect(page.getByText(/На сегодня:/)).toHaveCount(0);
});

test("a signed-in user with nothing due sees no line", async ({ page }) => {
  await mockReview(page, { due: [] });
  const listed = page.waitForResponse((response) => response.url().includes("/reader/words?due=today"));
  await page.goto("/");
  await listed;
  await settle(page);
  await expect(page.getByRole("heading", { name: /Читайте документацию/ })).toBeVisible();
  await expect(page.getByText(/На сегодня:/)).toHaveCount(0);
});

// Real backend --------------------------------------------------------------

/** A throwaway account made through the API; the session cookie stays in the page's context. */
async function signUp(page: Page): Promise<void> {
  const session = await page.request.post("/api/v1/browser-session", { headers: { Origin: ORIGIN }, data: {} });
  const headers = { Origin: ORIGIN, "X-CSRF-Token": (await session.json()).csrf_token };
  let run = await (await page.request.post("/api/v1/onboarding", { headers, data: {} })).json();
  while (run.status === "active") {
    run = await (
      await page.request.post(`/api/v1/onboarding/${run.id}/answers`, {
        headers,
        data: { step_id: run.step.id, mode: "all_known", word_ids: [], content_version: run.bundle_version },
      })
    ).json();
  }
  const registered = await page.request.post("/api/v1/auth/register", {
    headers,
    data: { username: `e2e_${Date.now()}_${Math.random().toString(36).slice(2, 8)}_rv`, password: PASSWORD, run_id: run.id },
  });
  expect(registered.status()).toBe(201);
  // The onboarding run restores the flow screen on "/": the brand link of the account page leads home.
  await page.goto("/account");
  // Click only once the cabinet is drawn: while "Загружаем…" shows, the brand link is a plain
  // link, and a full reload of "/" lands on the restored onboarding result instead of home.
  await expect(page.getByRole("heading", { name: "Мои статьи" })).toBeVisible();
  await page.getByRole("link", { name: /English for Developers/ }).click();
  await expect(page.getByRole("heading", { name: /Читайте документацию/ })).toBeVisible();
}

async function readText(page: Page, text: string) {
  await page.locator("label.import-mode", { hasText: "Текст" }).click();
  await page.getByLabel("Текст на английском").fill(text);
  await page.getByRole("button", { name: "Начать чтение" }).click();
  await expect(page.locator("[lang='en'].reader-body")).toBeVisible();
}

async function saveWord(page: Page, name: string) {
  await page.locator("[lang='en'].reader-body").getByRole("button", { name, exact: true }).click();
  const popup = page.getByRole("dialog", { name: /Перевод слова/ });
  await popup.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(popup.getByText("✓ Сохранено")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(popup).toHaveCount(0);
}

const isDue = (url: string) => url.includes("/reader/words?due=today");

test("end to end on the real backend: save a word, «На сегодня: 1», rate with the key 3, the finish", async ({ page }) => {
  await signUp(page);
  await readText(page, "Deploy notes\n\nWe deployed the service today.");
  await saveWord(page, "deployed");
  // DR12: the end of the article.
  await expect(page.getByRole("heading", { name: "Из этой статьи вы сохранили 1 слово" })).toBeVisible();

  const listed = page.waitForResponse((response) => isDue(response.url()));
  await page.getByRole("button", { name: "На главную" }).click();
  await listed;
  await expect(page.getByText("На сегодня: 1")).toBeVisible();
  await reviewButton(page).click();

  await expect(heading(page)).toBeFocused();
  await expect(page.locator(".review-lemma")).toHaveText("deploy");
  await page.keyboard.press("Space");
  await expect(page.locator("p[lang='ru']", { hasText: "развёртывать" })).toBeVisible();
  await expect(page.locator("mark.review-mark")).toHaveText("deployed");
  await expect(page.getByText("Deploy notes")).toBeVisible();
  const reviewed = page.waitForResponse((response) => isReviewPost(response.url(), response.request().method()));
  await page.keyboard.press("3");
  const response = await reviewed;
  expect((await response.json()).interval_days).toBe(3);
  await expect(page.getByText("Повторено 1 слово · Следующие повторения запланированы")).toBeVisible();

  const home = page.waitForResponse((r) => isDue(r.url()));
  await page.getByRole("button", { name: "На главную" }).click();
  await home;
  await settle(page);
  await expect(page.getByRole("heading", { name: /Читайте документацию/ })).toBeVisible();
  await expect(page.getByText(/На сегодня:/)).toHaveCount(0);
});

test("the labels of the buttons are what the server schedules", async ({ page }) => {
  await signUp(page);
  await readText(page, "The service was deployed on the branch. Restart the worker.");
  for (const name of ["service", "deployed", "branch", "Restart"]) await saveWord(page, name);
  await page.getByRole("button", { name: "На главную" }).click();
  await reviewButton(page).click();
  await expect(page.locator(".review-lemma")).toBeVisible();

  for (let ratingNumber = 1; ratingNumber <= 4; ratingNumber += 1) {
    await page.keyboard.press("Space");
    const button = page.getByRole("group", { name: "Оценка" }).getByRole("button").nth(ratingNumber - 1);
    const label = (await button.innerText()).replace(/\s+/g, " ");
    const reviewed = page.waitForResponse((response) => isReviewPost(response.url(), response.request().method()));
    const sent = Date.now();
    await page.keyboard.press(String(ratingNumber));
    const saved = await (await reviewed).json();
    if (ratingNumber === 1) {
      expect(label).toContain("<1 мин");
      expect(saved.interval_days).toBe(0);
      const wait = Date.parse(saved.due_at) - sent;
      expect(wait).toBeGreaterThan(30_000);
      expect(wait).toBeLessThan(90_000);
    } else {
      expect(label).toContain(`${saved.interval_days} дн`);
    }
    // «Не вспомнил» came back at the end: five cards in all.
    if (ratingNumber < 4) await expect(page.getByText(`${ratingNumber + 1} из 5`, { exact: true })).toBeVisible();
  }
  await expect(page.getByText("5 из 5", { exact: true })).toBeVisible();
  await expect(page.locator(".review-lemma")).toHaveText("service");
  await page.keyboard.press("Space");
  await page.keyboard.press("3");
  await expect(page.getByText("Повторено 4 слова · Следующие повторения запланированы")).toBeVisible();
});

test("the end of an article counts its own words and «Повторить их» reviews all of them, due or not", async ({ page }) => {
  await signUp(page);
  await readText(page, "First article\n\nWe deployed the service.");
  await saveWord(page, "deployed");
  await page.getByRole("button", { name: "На главную" }).click();
  let lookups = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/reader/documents") && request.method() === "GET") lookups += 1;
  });
  const listed = page.waitForResponse(
    (response) => response.url().endsWith("/reader/documents") && response.request().method() === "GET",
  );
  await readText(page, "Second article\n\nMerge the branch today.");
  // Nothing saved from this article yet: no block (one word of the bank is not of this article).
  await listed;
  await settle(page);
  await expect(page.getByRole("heading", { name: /Из этой статьи/ })).toHaveCount(0);
  const lookedUp = lookups;
  await saveWord(page, "branch");
  await expect(page.getByRole("heading", { name: "Из этой статьи вы сохранили 1 слово" })).toBeVisible();
  // The article's id is known from the save: no search of the list for it.
  expect(lookups).toBe(lookedUp);

  // The end-of-article count asks with document_id too: wait for the review's own request (no `due`).
  const requested = page.waitForRequest((request) => request.url().includes("document_id=") && request.method() === "GET");
  await page.getByRole("button", { name: "Повторить их" }).click();
  expect((await requested).url()).not.toContain("due=");
  await expect(heading(page)).toBeFocused();
  await expect(page.getByText("1 из 1", { exact: true })).toBeVisible();
  await expect(page.locator(".review-lemma")).toHaveText("branch");
  await page.keyboard.press("Space");
  await expect(page.getByText("Second article")).toBeVisible();
  await page.keyboard.press("4");
  await expect(page.getByText("Повторено 1 слово · Следующие повторения запланированы")).toBeVisible();

  // Back to the article it came from; the word is not due any more, yet the article is still reviewed whole.
  await page.getByRole("button", { name: "На главную" }).click();
  await expect(page.getByRole("heading", { name: "Second article" })).toBeVisible();
  await page.getByRole("button", { name: "Повторить их" }).click();
  await expect(page.getByText("1 из 1", { exact: true })).toBeVisible();
  await expect(page.locator(".review-lemma")).toHaveText("branch");
});

test("a reload of the review screen stays on it, with the article filter", async ({ page }) => {
  await signUp(page);
  await readText(page, "Second article\n\nMerge the branch today.");
  await saveWord(page, "branch");
  await page.getByRole("button", { name: "Повторить их" }).click();
  await expect(page.locator(".review-lemma")).toHaveText("branch");
  await expect(page).toHaveURL(/\/review$/);

  await page.reload();
  await expect(heading(page)).toBeVisible();
  await expect(page.locator(".review-lemma")).toHaveText("branch");
  await expect(page.getByText("1 из 1", { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/review$/);
  // A guest has nothing to review: the same address leads to the home page.
  await page.context().clearCookies();
  await page.reload();
  await expect(page.getByRole("heading", { name: /Читайте документацию/ })).toBeVisible();
});

test("a guest sees no end-of-article block even when the lists would answer", async ({ page }) => {
  // The article is "saved" and has words for anybody who asks: only the session check hides the block.
  let sha = "";
  page.on("response", async (response) => {
    if (response.url().endsWith("/reader/extract")) sha = (await response.json()).text_sha256;
  });
  await page.route("**/api/v1/reader/documents", (route) =>
    route.fulfill({ json: [{ id: "d1", text_sha256: sha }] }),
  );
  await page.route(
    (url) => url.pathname === "/api/v1/reader/words",
    (route) => route.fulfill({ json: [wordJson(DEPLOY)] }),
  );
  await page.goto("/");
  await readText(page, "Guest notes\n\nWe deployed the service today.");
  await settle(page);
  await expect(page.getByRole("button", { name: "Повторить их" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /Из этой статьи/ })).toHaveCount(0);
});

// Keys ----------------------------------------------------------------------

test("Ctrl+digit and a held key rate nothing", async ({ page }) => {
  const mock = await mockReview(page, { due: [DEPLOY, BRANCH] });
  await openReview(page);
  await page.keyboard.press("Space");
  await page.keyboard.press("Control+3");
  await page.keyboard.press("Meta+3");
  await expect(rate(page, "Вспомнил")).toBeVisible();
  expect(mock.reviews).toEqual([]);
  // Holding "3": only the first press rates, the repeats do not touch the next card.
  await page.keyboard.down("3");
  await expect(page.getByText("2 из 2", { exact: true })).toBeVisible();
  await page.keyboard.press("Space");
  await expect(rate(page, "Вспомнил")).toBeVisible();
  await page.keyboard.down("3");
  await page.keyboard.up("3");
  await expect(page.getByText("2 из 2", { exact: true })).toBeVisible();
  expect(mock.reviews).toHaveLength(1);
});

test("Space on a focused «На главную» presses it instead of showing the back", async ({ page }) => {
  await mockReview(page, { due: [DEPLOY] });
  await openReview(page);
  await page.getByRole("button", { name: "На главную" }).focus();
  await page.keyboard.press("Space");
  await expect(page.getByRole("heading", { name: /Читайте документацию/ })).toBeVisible();
});

// The highlighted form (unit) -------------------------------------------------

test.describe("the word under the marker", () => {
  const marked = (sentence: string, lemma: string) => splitSentence(sentence, lemma)?.[1] ?? null;

  test("the lemma and its regular forms, as whole words", () => {
    expect(marked("We deployed the service.", "deploy")).toBe("deployed");
    expect(marked("Deploying now", "deploy")).toBe("Deploying");
    expect(marked("It applies twice.", "apply")).toBe("applies");
    expect(marked("It applied twice.", "apply")).toBe("applied");
    expect(marked("We were using it.", "use")).toBe("using");
    expect(marked("It stopped.", "stop")).toBe("stopped");
    expect(marked("Merge the branches.", "branch")).toBe("branches");
    expect(splitSentence("We deployed it.", "deploy")).toEqual(["We ", "deployed", " it."]);
  });

  test("the exact word wins over a longer form that comes earlier", () => {
    expect(marked("Deployed first, then deploy again.", "deploy")).toBe("deploy");
  });

  test("a longer word is not the lemma, short lemmas included", () => {
    expect(marked("The user is here.", "use")).toBeNull();
    expect(marked("Open the application.", "apply")).toBeNull();
    expect(marked("Do it before lunch.", "be")).toBeNull();
    expect(marked("To be sure.", "be")).toBe("be");
    expect(marked("The user uses it.", "use")).toBe("uses");
  });

  test("an irregular form is not found: no marker", () => {
    expect(splitSentence("It was broken.", "break")).toBeNull();
  });
});

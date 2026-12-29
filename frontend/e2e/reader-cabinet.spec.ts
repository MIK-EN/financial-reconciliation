import { expect, type Locator, type Page, type Route, test } from "@playwright/test";
import { createAccount, PASSWORD } from "./account-api-helper";

const CSRF = "e2e-account-csrf";
const ACCOUNT = {
  user_id: "00000000-0000-4000-8000-000000000001",
  username: "cabinet_e2e",
  csrf_token: CSRF,
  current_run_id: null,
  expires_at: "2030-01-01T00:00:00Z",
};
const ID1 = "00000000-0000-4000-8000-0000000000a1";
const ID2 = "00000000-0000-4000-8000-0000000000a2";

const words = (page: Page): Locator => page.getByRole("region", { name: /^Мои слова/ });
const articles = (page: Page): Locator => page.getByRole("region", { name: "Мои статьи" });
const today = (page: Page): Locator => page.getByRole("region", { name: "На сегодня" });
const body = (page: Page): Locator => page.locator("[lang='en'].reader-body");
const popup = (page: Page): Locator => page.getByRole("dialog", { name: /Перевод слова/ });
/** The short lists are read-only: editing, deleting and the search live in the full ones. */
const showAll = (section: Locator) => section.getByRole("button", { name: "Показать все" }).click();
/** After an answer arrived the page still renders it: two frames later "absent" means absent for good. */
const settle = (page: Page) =>
  page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
const horizontalScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

// ---- Real backend -------------------------------------------------------------------------

async function register(page: Page, username: string) {
  await createAccount(page.request, username);
  await page.goto("/account");
  // The brand link leads home without a reload only once the cabinet is drawn.
  await expect(page.getByRole("heading", { name: "Мои статьи" })).toBeVisible();
}

const ARTICLE = ["Release notes", ...Array.from({ length: 40 }, (_, i) => `Part ${i}: we deploy the branch carefully today.`)].join("\n\n");

async function saveWord(page: Page, name: string, saved: string) {
  await body(page).getByRole("button", { name, exact: true }).first().click();
  await expect(popup(page).getByText(saved)).toBeVisible();
  await popup(page).getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(popup(page).getByText("✓ Сохранено")).toBeVisible();
  await page.keyboard.press("Escape");
}

const api = (page: Page, path: string) =>
  page.evaluate(async (url) => (await fetch(`/api/v1/reader/${url}`)).json(), path);

test("the cabinet lists the saved article and words; the article reopens where it was left, the bank is editable", async ({
  page,
}) => {
  await register(page, `e2e_${Date.now()}_cab`);
  // Nothing saved yet: both lists invite to the reader.
  await expect(today(page).getByText("На сегодня всё.")).toBeVisible();
  await expect(words(page).getByText("Сохраняйте слова в читалке")).toBeVisible();
  await expect(articles(page).getByRole("link", { name: "Откройте первую статью →" })).toBeVisible();
  // The old cards moved below under their own heading.
  await expect(page.getByRole("heading", { name: "Готовые наборы слов" })).toBeVisible();
  const order = await page.locator("main h2").allTextContents();
  expect(order).toEqual(["На сегодня", "Активность", "Мои слова", "Мои статьи", "Тренажёр", "Готовые наборы слов"]);

  await articles(page).getByRole("link", { name: "Откройте первую статью →" }).click();
  await page.locator("label.import-mode", { hasText: "Текст" }).click();
  await page.getByLabel("Текст на английском").fill(ARTICLE);
  await page.getByRole("button", { name: "Начать чтение" }).click();
  await expect(body(page)).toBeVisible();
  await saveWord(page, "branch", "ветка");
  await saveWord(page, "deploy", "развёртывать");

  // Leave at once after scrolling: the unmount sends the position without waiting for the pause.
  await page.evaluate(() => document.querySelector('[data-paragraph="15"]')?.scrollIntoView({ block: "start" }));
  await page.getByRole("button", { name: "На главную" }).click();
  let stored: { id: string; last_paragraph: number; title: string; word_count: number }[] = [];
  await expect
    .poll(async () => {
      stored = await api(page, "documents");
      return stored[0]?.last_paragraph ?? 0;
    })
    .toBeGreaterThanOrEqual(14);
  expect(stored).toHaveLength(1);
  expect(stored[0]?.title).toBe("Release notes");

  // DR3: the home page of a signed-in user continues the article.
  const resume = page.getByRole("button", { name: "Release notes", exact: true });
  await expect(page.getByText("Продолжить:")).toBeVisible();
  await page.getByRole("link", { name: "Кабинет" }).click();
  await expect(articles(page).getByText("Release notes")).toBeVisible();
  await expect(articles(page).getByText(/Вставленный текст · \d+ слов/)).toBeVisible();
  await expect(words(page).getByText("ветка", { exact: true })).toBeVisible();
  await expect(words(page).getByText("развёртывать", { exact: true })).toBeVisible();
  await expect(words(page).getByText("Release notes · повторить сегодня").first()).toBeVisible();
  await expect(today(page).getByText("К повторению: 2 слова")).toBeVisible();

  // F5 in the cabinet stays in the cabinet.
  await page.reload();
  await expect(page).toHaveURL(/\/account$/);
  await expect(articles(page).getByText("Release notes")).toBeVisible();

  // Opening the article restores the position from the server, not from this browser.
  await page.evaluate(() => window.localStorage.clear());
  await articles(page).getByRole("button", { name: "Release notes", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/read/${stored[0]?.id}$`));
  await expect(body(page)).toBeVisible();
  const saved = stored[0]?.last_paragraph ?? 0;
  await expect
    .poll(() => page.locator(`[data-paragraph="${saved}"]`).evaluate((node) => Math.abs(node.getBoundingClientRect().top)))
    .toBeLessThan(40);
  // Saved words are underlined and the reader works as everywhere; F5 reopens the same article there.
  await expect(body(page).getByRole("button", { name: "branch", exact: true }).first()).toHaveClass(/is-saved/);
  await page.reload();
  await expect(page).toHaveURL(new RegExp(`/read/${stored[0]?.id}$`));
  await expect(body(page)).toBeVisible();
  await expect
    .poll(() => page.locator(`[data-paragraph="${saved}"]`).evaluate((node) => Math.abs(node.getBoundingClientRect().top)))
    .toBeLessThan(40);

  // The home line leads to the same article.
  await page.getByRole("button", { name: "На главную" }).click();
  await resume.click();
  await expect(page).toHaveURL(new RegExp(`/read/${stored[0]?.id}$`));
  await expect(body(page)).toBeVisible();
  await page.getByRole("button", { name: "На главную" }).click();
  await page.getByRole("link", { name: "Кабинет" }).click();

  // Edit: Esc cancels, Enter saves; the server holds the new translation.
  await showAll(words(page));
  await words(page).getByRole("button", { name: "Изменить перевод: branch" }).click();
  const field = words(page).getByLabel("Перевод слова branch");
  await field.fill("не сохранять");
  await page.keyboard.press("Escape");
  await expect(field).toHaveCount(0);
  await expect(words(page).getByText("ветка", { exact: true })).toBeVisible();
  await expect(words(page).getByRole("button", { name: "Изменить перевод: branch" })).toBeFocused();
  await words(page).getByRole("button", { name: "Изменить перевод: branch" }).click();
  await field.fill("ветвь");
  const patched = page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().includes("/words/"));
  await page.keyboard.press("Enter");
  expect((await patched).status()).toBe(200);
  await expect(words(page).getByText("ветвь", { exact: true })).toBeVisible();
  await settle(page);
  expect((await api(page, "words")).map((w: { translation: string }) => w.translation).sort()).toEqual(["ветвь", "развёртывать"]);

  // Search narrows the list.
  await words(page).getByLabel("Поиск по словам").fill("ветв");
  await expect(words(page).getByRole("listitem")).toHaveCount(1);
  await words(page).getByLabel("Поиск по словам").fill("zzz");
  await expect(words(page).getByText("Ничего не найдено.")).toBeVisible();
  await words(page).getByLabel("Поиск по словам").fill("");

  // Delete a word: asked first, then gone on the server too.
  await words(page).getByRole("button", { name: "Удалить слово deploy" }).click();
  await words(page).getByRole("button", { name: "Отмена" }).click();
  await expect(words(page).getByRole("button", { name: "Удалить слово deploy" })).toBeFocused();
  await words(page).getByRole("button", { name: "Удалить слово deploy" }).click();
  await words(page).getByRole("button", { name: "Удалить", exact: true }).click();
  await expect(words(page).getByText("развёртывать")).toHaveCount(0);
  // The asking row is gone too, not just the translation: one word is left.
  await expect(words(page).getByRole("listitem")).toHaveCount(1);
  await expect(words(page).getByText(/Удалить слово «/)).toHaveCount(0);
  await settle(page);
  expect((await api(page, "lemmas")).lemmas).toEqual(["branch"]);

  // Delete the article: «Слова останутся в банке» — and they do.
  await showAll(articles(page));
  await articles(page).getByRole("button", { name: "Удалить статью Release notes" }).click();
  await expect(articles(page).getByText("Слова останутся в банке.")).toBeVisible();
  await articles(page).getByRole("button", { name: "Удалить статью", exact: true }).click();
  await expect(articles(page).getByRole("link", { name: "Откройте первую статью →" })).toBeVisible();
  await settle(page);
  expect(await api(page, "documents")).toEqual([]);
  await expect(words(page).getByText("ветвь", { exact: true })).toBeVisible();
  expect((await api(page, "lemmas")).lemmas).toEqual(["branch"]);
  await page.reload();
  await expect(words(page).getByText("Статья удалена · повторить сегодня")).toBeVisible();
  await page.goto("/");
  await expect(page.getByText("Продолжить:")).toHaveCount(0);
});

test("a guest sees no «Продолжить», no cabinet lists, and a saved-article address goes home", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await settle(page);
  await expect(page.getByText("Продолжить:")).toHaveCount(0);
  await expect(page.getByText("На сегодня")).toHaveCount(0);
  await page.goto(`/read/${ID1}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
});

// ---- Mocked server ------------------------------------------------------------------------

interface Doc {
  id: string;
  title: string;
  source_url: string | null;
  word_count: number;
  last_paragraph: number;
  created_at: string;
}
const doc = (id: string, title: string, over: Partial<Doc> = {}): Doc => ({
  id,
  title,
  source_url: null,
  word_count: 12,
  last_paragraph: 0,
  created_at: "2026-12-10T10:00:00Z",
  ...over,
});
const wordJson = (n: number, over: Record<string, unknown> = {}) => ({
  id: `w${n}`,
  lemma: `lemma${n}`,
  translation: `перевод ${n}`,
  ease: 2.5,
  interval_days: 0,
  repetitions: 0,
  review_count: 0,
  due_at: "2099-01-01T00:00:00Z",
  created_at: "2026-12-10T10:00:00Z",
  next_intervals: { 1: { minutes: 1 }, 2: { days: 1 }, 3: { days: 3 }, 4: { days: 6 } },
  sentence: `Sentence ${n}.`,
  document_id: ID1,
  document_title: "Notes",
  ...over,
});

/** 41 short paragraphs with one saveable word each: long enough to scroll. */
const docJson = (item: Doc) => ({
  ...item,
  text_sha256: "a".repeat(64),
  paragraphs: Array.from({ length: 41 }, (_, i) => [
    { t: `Part ${i}: we `, lemma: null },
    { t: "deploy", lemma: "deploy" },
    { t: " the service today.", lemma: null },
  ]),
});

interface Server {
  docs: Doc[];
  words: ReturnType<typeof wordJson>[];
  calls: string[];
  /** Overrides for one method+path pattern; return true when the route was handled. */
  handle?: (route: Route, method: string, path: string) => Promise<boolean> | boolean;
}

async function mockServer(page: Page, server: Server) {
  await page.route("**/api/v1/context", (route) =>
    route.fulfill({
      json: { anonymous_session_id: null, csrf_token: null, saved_run_ids: [], anonymous_run_id: null, account: ACCOUNT },
    }),
  );
  await page.route("**/api/v1/account/stats", (route) =>
    route.fulfill({
      json: { selected_level: null, trainer_solved: 0, trainer_correct: 0, active_days: 0, current_streak: 0, days: [] },
    }),
  );
  await page.route(
    (url) => url.pathname.startsWith("/api/v1/reader/"),
    async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname.replace("/api/v1/reader/", "");
      const method = request.method();
      server.calls.push(`${method} ${path}`);
      if (server.handle !== undefined && (await server.handle(route, method, path))) return;
      if (method === "GET" && path === "documents") return route.fulfill({ json: server.docs });
      if (method === "GET" && path === "words") return route.fulfill({ json: server.words });
      if (method === "GET" && path.startsWith("documents/")) {
        const found = server.docs.find((item) => path.endsWith(item.id));
        return route.fulfill(found === undefined ? { status: 404, json: { code: "document_not_found", message: "x" } } : { json: docJson(found) });
      }
      if (method === "PATCH" && path.startsWith("documents/")) return route.fulfill({ json: server.docs[0] ?? {} });
      if (method === "DELETE" && path.startsWith("documents/")) {
        server.docs = server.docs.filter((item) => !path.endsWith(item.id));
        return route.fulfill({ status: 204 });
      }
      if (method === "DELETE" && path.startsWith("words/")) {
        server.words = server.words.filter((item) => !path.endsWith(item.id));
        return route.fulfill({ status: 204 });
      }
      if (method === "PATCH" && path.startsWith("words/")) {
        const word = server.words.find((w) => path.endsWith(w.id));
        return route.fulfill({ json: { ...word, translation: request.postDataJSON().translation, sentence: undefined } });
      }
      return route.fulfill({ status: 404, json: { code: "x", message: "x" } });
    },
  );
}

test("empty states, skeleton rows while loading, and the review link", async ({ page }) => {
  const server: Server = {
    docs: [],
    words: [],
    calls: [],
    handle: async (_route, method, path) => {
      if (method === "GET" && path === "documents") {
        await new Promise((done) => setTimeout(done, 500));
      }
      return false;
    },
  };
  await mockServer(page, server);
  await page.goto("/account");
  await expect(articles(page).locator(".cabinet-skeleton").first()).toBeVisible();
  await expect(articles(page).getByRole("link", { name: "Откройте первую статью →" })).toBeVisible();
  await expect(words(page).getByText("Сохраняйте слова в читалке")).toBeVisible();
  await expect(articles(page).locator(".cabinet-skeleton")).toHaveCount(0);
});

test("«Повторить» in the cabinet opens the review; F5 there stays on the review", async ({ page }) => {
  await mockServer(page, { docs: [], words: [wordJson(1, { due_at: "2020-01-01T00:00:00Z" })], calls: [] });
  await page.goto("/account");
  await expect(today(page).getByText("К повторению: 1 слово")).toBeVisible();
  await today(page).getByRole("button", { name: "Повторить" }).click();
  await expect(page).toHaveURL(/\/review$/);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Повторение" })).toBeVisible();
});

test("a failed list offers «Ещё раз»; a failed delete or save keeps the row and says so", async ({ page }) => {
  let failList = true;
  let failDelete = true;
  let failPatch = true;
  const server: Server = {
    docs: [doc(ID1, "Notes")],
    words: [wordJson(1)],
    calls: [],
    handle: (route, method, path) => {
      if (method === "GET" && path === "documents" && failList) {
        void route.fulfill({ status: 500, json: { code: "boom", message: "boom" } });
        return true;
      }
      if (method === "DELETE" && failDelete) {
        failDelete = false;
        void route.fulfill({ status: 500, json: { code: "boom", message: "boom" } });
        return true;
      }
      if (method === "PATCH" && failPatch) {
        failPatch = false;
        void route.fulfill({ status: 500, json: { code: "boom", message: "boom" } });
        return true;
      }
      return false;
    },
  };
  await mockServer(page, server);
  await page.goto("/account");
  await expect(articles(page).getByRole("alert")).toContainText("Не удалось загрузить статьи");
  // React runs effects twice in development: the failure is switched off by the test, not by a counter.
  failList = false;
  await articles(page).getByRole("button", { name: "Ещё раз" }).click();
  await showAll(articles(page));
  await showAll(words(page));
  await expect(articles(page).getByRole("button", { name: "Notes", exact: true })).toBeVisible();

  await articles(page).getByRole("button", { name: "Удалить статью Notes" }).click();
  await articles(page).getByRole("button", { name: "Удалить статью", exact: true }).click();
  await expect(articles(page).getByRole("alert")).toContainText("Не удалось удалить статью");
  await articles(page).getByRole("button", { name: "Удалить статью", exact: true }).click();
  await expect(articles(page).getByRole("link", { name: "Откройте первую статью →" })).toBeVisible();

  await words(page).getByRole("button", { name: /^Изменить перевод/ }).click();
  await words(page).getByRole("textbox", { name: /^Перевод слова/ }).fill("новый");
  await page.keyboard.press("Enter");
  await expect(words(page).getByRole("alert")).toContainText("Не сохранилось");
  await expect(words(page).getByRole("textbox", { name: /^Перевод слова/ })).toHaveValue("новый");
  await page.keyboard.press("Enter");
  await expect(words(page).getByText("новый", { exact: true })).toBeVisible();
  await expect(words(page).getByText("Статья удалена · повтор через", { exact: false })).toBeVisible();
  await expect(words(page).getByText("Sentence 1.")).toBeVisible();
});

test("100+ words: the list shows 20 at a time and the search looks through all of them", async ({ page }) => {
  const list = Array.from({ length: 105 }, (_, i) => wordJson(i + 1, { translation: `слово ${i}` }));
  await mockServer(page, { docs: [], words: list, calls: [] });
  await page.goto("/account");
  await showAll(words(page));
  await expect(words(page).getByRole("listitem")).toHaveCount(20);
  await words(page).getByRole("button", { name: "Показать ещё · 85" }).click();
  await expect(words(page).getByRole("listitem")).toHaveCount(40);
  await words(page).getByLabel("Поиск по словам").fill("слово 104");
  await expect(words(page).getByRole("listitem")).toHaveCount(1);
  await expect(words(page).getByRole("button", { name: "Показать ещё" })).toHaveCount(0);
});

test("deleting an article that is already gone is not an error", async ({ page }) => {
  const server: Server = {
    docs: [doc(ID1, "Notes"), doc(ID2, "Old", { created_at: "2026-12-01T10:00:00Z" })],
    words: [],
    calls: [],
    handle: (route, method, path) => {
      if (method === "DELETE" && path === `documents/${ID2}`) {
        void route.fulfill({ status: 404, json: { code: "document_not_found", message: "x" } });
        return true;
      }
      return false;
    },
  };
  await mockServer(page, server);
  await page.goto("/account");
  await showAll(articles(page));
  await articles(page).getByRole("button", { name: "Удалить статью Old" }).click();
  await articles(page).getByRole("button", { name: "Удалить статью", exact: true }).click();
  await expect(articles(page).getByRole("button", { name: "Old" })).toHaveCount(0);
  await settle(page);
  await expect(articles(page).getByRole("alert")).toHaveCount(0);
  await expect(articles(page).getByRole("button", { name: "Notes", exact: true })).toBeVisible();
});

test("a session that ended under a delete asks to sign in", async ({ page }) => {
  await mockServer(page, {
    docs: [],
    words: [wordJson(1)],
    calls: [],
    handle: (route, method) => {
      if (method === "DELETE") {
        void route.fulfill({ status: 401, json: { code: "unauthorized", message: "x" } });
        return true;
      }
      return false;
    },
  });
  await page.goto("/account");
  await showAll(words(page));
  await words(page).getByRole("button", { name: "Удалить слово lemma1" }).click();
  await words(page).getByRole("button", { name: "Удалить", exact: true }).click();
  await expect(page.getByLabel("Логин")).toBeVisible();
});

test("a saved article that is gone shows a message and a way back; a failed load retries", async ({ page }) => {
  let gone = false;
  await mockServer(page, {
    docs: [],
    words: [],
    calls: [],
    handle: (route, method, path) => {
      if (method === "GET" && path === `documents/${ID1}`) {
        void route.fulfill(
          !gone
            ? { status: 500, json: { code: "boom", message: "boom" } }
            : { status: 404, json: { code: "document_not_found", message: "x" } },
        );
        return true;
      }
      return false;
    },
  });
  await page.goto(`/read/${ID1}`);
  await expect(page.getByRole("alert")).toContainText("Не удалось открыть статью");
  gone = true;
  await page.getByRole("button", { name: "Ещё раз" }).click();
  await expect(page.getByRole("alert")).toContainText("Статья не найдена");
  await page.getByRole("button", { name: "В кабинет" }).click();
  await expect(page).toHaveURL(/\/account$/);
});

test("the home line continues the newest article; the cabinet works from the keyboard alone", async ({ page }) => {
  await mockServer(page, {
    docs: [doc(ID1, "Newest notes"), doc(ID2, "Older", { created_at: "2026-12-01T10:00:00Z" })],
    words: [wordJson(1)],
    calls: [],
  });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Newest notes" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Older" })).toHaveCount(0);
  await page.goto("/account");
  await showAll(words(page));
  await expect(words(page).getByRole("listitem")).toHaveCount(1);
  const edit = words(page).getByRole("button", { name: /^Изменить перевод/ });
  await edit.focus();
  await page.keyboard.press("Enter");
  await expect(words(page).getByRole("textbox", { name: /^Перевод слова/ })).toBeFocused();
  await page.keyboard.type("x");
  await page.keyboard.press("Escape");
  await expect(edit).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(words(page).getByText(/Удалить слово/)).toBeVisible();
  // The safe answer holds the focus: Enter cancels and the focus goes back to where it was.
  await expect(words(page).getByRole("button", { name: "Отмена" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(words(page).getByRole("button", { name: /^Удалить слово/ })).toBeFocused();
});

test("on a 375 px phone the cabinet does not scroll sideways", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  const long = "supercalifragilisticexpialidocious".repeat(3);
  await mockServer(page, {
    docs: [doc(ID1, `A very long title ${long}`, { source_url: `https://${long}.example.com/x` })],
    words: [wordJson(1, { translation: long, sentence: `We ${long} it.` })],
    calls: [],
  });
  await page.goto("/account");
  await expect(articles(page).getByRole("button", { name: /^A very long title/, exact: false })).toBeVisible();
  await expect(words(page).getByText(long, { exact: true }).first()).toBeVisible();
  expect(await horizontalScroll(page)).toBe(0);
  await showAll(words(page));
  await showAll(articles(page));
  expect(await horizontalScroll(page)).toBe(0);
});

// ---- Review fixes -------------------------------------------------------------------------

const scrollTo = async (page: Page, paragraph: number) => {
  await page.evaluate((n) => document.querySelector(`[data-paragraph="${n}"]`)?.scrollIntoView({ block: "start" }), paragraph);
  await settle(page);
};
const isPatch = (request: { method(): string; url(): string }) =>
  request.method() === "PATCH" && request.url().includes("/documents/");

test("the position reaches the server when the article is saved after scrolling, and for a text read again", async ({
  page,
}) => {
  await register(page, `e2e_${Date.now()}_pos`);
  await page.getByRole("link", { name: /English for Developers/ }).click();
  await page.locator("label.import-mode", { hasText: "Текст" }).click();
  await page.getByLabel("Текст на английском").fill(ARTICLE);
  await page.getByRole("button", { name: "Начать чтение" }).click();
  await expect(body(page)).toBeVisible();

  // Scrolled first, saved a word second: the article's id appears only now.
  await scrollTo(page, 15);
  await page.locator('[data-paragraph="15"] [data-lemma="branch"]').click();
  await popup(page).getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(popup(page).getByText("✓ Сохранено")).toBeVisible();
  await page.keyboard.press("Escape");
  // Still in the reader: the position went out as soon as the article got its id, not on leaving.
  await expect
    .poll(async () => ((await api(page, "documents")) as { last_paragraph: number }[])[0]?.last_paragraph ?? 0)
    .toBeGreaterThanOrEqual(14);
  await page.getByRole("button", { name: "На главную" }).click();

  // The same text read again: it starts where the server says, and a new position replaces the old one.
  await page.evaluate(() => window.localStorage.clear());
  await page.locator("label.import-mode", { hasText: "Текст" }).click();
  await page.getByLabel("Текст на английском").fill(ARTICLE);
  await page.getByRole("button", { name: "Начать чтение" }).click();
  await expect(body(page)).toBeVisible();
  await expect
    .poll(() => page.locator('[data-paragraph="15"]').evaluate((node) => Math.abs(node.getBoundingClientRect().top)))
    .toBeLessThan(40);
  await scrollTo(page, 5);
  await page.getByRole("button", { name: "На главную" }).click();
  await expect
    .poll(async () => ((await api(page, "documents")) as { last_paragraph: number }[])[0]?.last_paragraph ?? 0)
    .toBeLessThanOrEqual(6);
});

test("leaving a saved article sends the position at once, not after the pause; hiding the page does too", async ({
  page,
}) => {
  await mockServer(page, { docs: [doc(ID1, "Notes")], words: [], calls: [] });
  await page.goto(`/read/${ID1}`);
  await expect(body(page)).toBeVisible();
  await scrollTo(page, 8);
  // The pause before a write is 600 ms: a request sooner than that is the flush on leaving.
  const sent = page.waitForRequest(isPatch, { timeout: 350 });
  await page.getByRole("button", { name: "На главную" }).click();
  expect((await sent).postDataJSON()).toEqual({ last_paragraph: 8 });

  await page.goto(`/read/${ID1}`);
  await expect(body(page)).toBeVisible();
  await scrollTo(page, 9);
  const hidden = page.waitForRequest(isPatch, { timeout: 350 });
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect((await hidden).postDataJSON()).toEqual({ last_paragraph: 9 });
});

test("a second position is not sent while the first is in flight, so the old one never wins", async ({ page }) => {
  const bodies: number[] = [];
  let release: () => void = () => undefined;
  const gate = new Promise<void>((done) => (release = done));
  await mockServer(page, {
    docs: [doc(ID1, "Notes")],
    words: [],
    calls: [],
    handle: async (route, method, path) => {
      if (method !== "PATCH" || !path.startsWith("documents/")) return false;
      bodies.push(route.request().postDataJSON().last_paragraph);
      if (bodies.length === 1) await gate;
      await route.fulfill({ json: doc(ID1, "Notes") });
      return true;
    },
  });
  await page.goto(`/read/${ID1}`);
  await expect(body(page)).toBeVisible();
  await scrollTo(page, 8);
  await expect.poll(() => bodies.length).toBe(1);
  await scrollTo(page, 16);
  await page.waitForTimeout(900); // longer than the pause: the second write is due and must still wait
  expect(bodies).toEqual([8]);
  release();
  await expect.poll(() => bodies).toEqual([8, 16]);
});

test("a session that ended under a save in a saved article opens the sign-in dialog; the word is saved after it", async ({
  page,
}) => {
  let puts = 0;
  await mockServer(page, {
    docs: [doc(ID1, "Notes")],
    words: [],
    calls: [],
    handle: (route, method, path) => {
      if (path.startsWith("dictionary/")) {
        void route.fulfill({ json: { lemma: "deploy", meanings: [{ translation: "развёртывать", source: "glossary" }] } });
        return true;
      }
      if (path === "lemmas") {
        void route.fulfill({ json: { lemmas: [] } });
        return true;
      }
      if (method === "PUT") {
        puts += 1;
        void route.fulfill(puts === 1 ? { status: 401, json: { code: "authentication_required", message: "x" } } : { json: { id: "w1" } });
        return true;
      }
      return false;
    },
  });
  await page.route("**/api/v1/auth/login", (route) => route.fulfill({ json: ACCOUNT }));
  await page.goto(`/read/${ID1}`);
  await body(page).getByRole("button", { name: "deploy", exact: true }).first().click();
  await popup(page).getByRole("button", { name: "Сохранить", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Войти", exact: true });
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/read/${ID1}$`));
  await dialog.getByLabel("Логин").fill("cabinet_e2e");
  await dialog.getByLabel("Пароль").fill(PASSWORD);
  await dialog.getByRole("button", { name: "Войти", exact: true }).click();
  await expect(popup(page).getByText("✓ Сохранено")).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/read/${ID1}$`));
  expect(puts).toBe(2);
});

test("an address that is not an article id says «Статья не найдена»", async ({ page }) => {
  const server: Server = { docs: [], words: [], calls: [] };
  await mockServer(page, server);
  for (const id of ["not-a-uuid", "-".repeat(36)]) {
    await page.goto(`/read/${id}`);
    await expect(page.getByRole("alert")).toContainText("Статья не найдена");
  }
  // Decided on the client: such an id never reaches the server.
  expect(server.calls.filter((call) => call.startsWith("GET documents/"))).toEqual([]);
});

test("deleting an article updates the words, deleting a word updates today's count; no stale rows", async ({ page }) => {
  const past = "2020-01-01T00:00:00Z";
  await mockServer(page, {
    docs: [doc(ID1, "Notes")],
    words: [wordJson(1, { due_at: past, document_id: ID1 }), wordJson(2, { due_at: past, document_id: ID1 })],
    calls: [],
  });
  await page.goto("/account");
  await expect(today(page).getByText("К повторению: 2 слова")).toBeVisible();
  await expect(words(page).getByText("Notes · повторить сегодня")).toHaveCount(2);

  await showAll(words(page));
  await showAll(articles(page));
  await articles(page).getByRole("button", { name: "Удалить статью Notes" }).click();
  await articles(page).getByRole("button", { name: "Удалить статью", exact: true }).click();
  await expect(articles(page).getByRole("link", { name: "Откройте первую статью →" })).toBeVisible();
  await settle(page);
  await expect(words(page).getByText("Статья удалена · повторить сегодня")).toHaveCount(2);
  await expect(words(page).getByText("Notes · ")).toHaveCount(0);

  // By the keyboard: the confirmation is a group inside the row, and the focus lands on something visible.
  await words(page).getByRole("button", { name: "Удалить слово lemma1" }).focus();
  await page.keyboard.press("Enter");
  expect(await page.locator("li[role='group']").count()).toBe(0);
  await expect(words(page).getByRole("group", { name: "Удалить слово lemma1" })).toBeVisible();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Enter");
  await expect(words(page).getByText("lemma1", { exact: true })).toHaveCount(0);
  await settle(page);
  await expect(today(page).getByText("К повторению: 1 слово")).toBeVisible();
  const heading = page.getByRole("heading", { name: /^Мои слова/ });
  await expect(heading).toBeFocused();
  expect(await heading.evaluate((node) => getComputedStyle(node).outlineStyle)).not.toBe("none");
});

test("a translation edit of a word deleted elsewhere removes the row and says so", async ({ page }) => {
  await mockServer(page, {
    docs: [],
    words: [wordJson(1)],
    calls: [],
    handle: (route, method) => {
      if (method !== "PATCH") return false;
      void route.fulfill({ status: 404, json: { code: "word_not_found", message: "x" } });
      return true;
    },
  });
  await page.goto("/account");
  await showAll(words(page));
  await words(page).getByRole("button", { name: "Изменить перевод: lemma1" }).click();
  await words(page).getByLabel("Перевод слова lemma1").fill("новый");
  await page.keyboard.press("Enter");
  await expect(words(page).getByRole("status")).toContainText("Слово «lemma1» уже удалено.");
  await settle(page);
  await expect(words(page).getByRole("alert")).toHaveCount(0);
  await expect(words(page).getByRole("listitem")).toHaveCount(0);
});

test("the home page of a signed-in user shows «Продолжить» (the newest article, not the last read) and «На сегодня» as one line", async ({
  page,
}) => {
  await mockServer(page, {
    docs: [doc(ID2, "Older read last", { created_at: "2026-12-01T10:00:00Z", last_paragraph: 30 }), doc(ID1, "Newest by date")].sort(
      (a, b) => b.created_at.localeCompare(a.created_at),
    ),
    words: [wordJson(1, { due_at: "2020-01-01T00:00:00Z" })],
    calls: [],
  });
  await page.goto("/");
  await expect(page.locator(".due-line")).toHaveCount(1);
  await expect(page.locator(".due-line")).toContainText("Продолжить:");
  await expect(page.locator(".due-line")).toContainText("На сегодня: 1");
  // Deliberately the newest by creation date: «last read» needs `last_read_at` on the server (BACKLOG).
  await expect(page.locator(".due-line").getByRole("button", { name: "Newest by date" })).toBeVisible();
  await expect(page.locator(".due-line").getByRole("button", { name: "Older read last" })).toHaveCount(0);
});

import { expect, type Page, test } from "@playwright/test";

// Import by link: the page queues a job and asks for its status.
const url = "https://example.test/docs";
const JOB = "00000000-0000-4000-8000-000000000001";
const ARTICLE = {
  title: "Big page",
  source_url: url,
  text: "Hello world.",
  text_sha256: "a".repeat(64),
  truncated: true,
  paragraphs: [[{ t: "Hello", lemma: "hello" }, { t: " world.", lemma: null }]],
};

async function submitUrl(page: Page, value = url) {
  await page.goto("/");
  await page.getByLabel("Адрес страницы").fill(value);
  await page.getByRole("button", { name: "Начать чтение" }).click();
}

function mockCreate(page: Page, status: number, body: string, contentType = "application/json") {
  return page.route("**/api/v1/reader/imports", (route) =>
    route.fulfill({ status, contentType, body }),
  );
}

/** Accepts the job, then answers the polls in turn; the last answer repeats. */
async function mockJob(page: Page, ...answers: { status?: number; body: unknown }[]) {
  await mockCreate(page, 202, JSON.stringify({ id: JOB }));
  const polls = { count: 0 };
  await page.route(`**/api/v1/reader/imports/${JOB}`, (route) => {
    const answer = answers[Math.min(polls.count, answers.length - 1)];
    polls.count += 1;
    return route.fulfill({
      status: answer?.status ?? 200,
      contentType: "application/json",
      body: JSON.stringify(answer?.body),
    });
  });
  return polls;
}

const queued = { body: { status: "queued" } };

test("a link is imported by the real worker", async ({ page }) => {
  await submitUrl(page);
  await expect(page.locator("[lang='en'].reader-body")).toContainText("Second paragraph.");
});

test("a failure of the real worker is explained", async ({ page }) => {
  await submitUrl(page, "https://example.test/refused");
  await expect(page.getByRole("alert")).toContainText("не веб-страница");
});

test("the status is asked until the article is ready, also after nginx's 429", async ({ page }) => {
  const polls = await mockJob(
    page,
    queued,
    { status: 429, body: {} },
    { body: { status: "running" } },
    { body: { status: "done", article: ARTICLE } },
  );
  await submitUrl(page);
  await expect(page.getByRole("heading", { name: "Big page" })).toBeVisible();
  await expect(page.getByText("показана первая часть")).toBeVisible();
  expect(polls.count).toBe(4);
});

test("a short outage does not end the import", async ({ page }) => {
  const down = { status: 502, body: {} };
  await mockJob(page, down, down, down, { body: { status: "done", article: ARTICLE } });
  await submitUrl(page);
  await expect(page.getByRole("heading", { name: "Big page" })).toBeVisible();
});

test("a lasting outage ends the import with a message", async ({ page }) => {
  const polls = await mockJob(page, { status: 502, body: {} });
  await submitUrl(page);
  await expect(page.getByRole("alert")).toContainText("временно недоступен", { timeout: 20_000 });
  expect(polls.count).toBe(11);
});

test("a failed link import keeps the link and moves focus to the text field", async ({ page }) => {
  await mockJob(page, { body: { status: "failed", code: "not_html", message: "x" } });
  await submitUrl(page);
  await expect(page.getByRole("alert")).toContainText("не веб-страница");

  await page.getByRole("button", { name: "Вставить текст" }).click();
  await expect(page.getByLabel("Текст на английском")).toBeFocused();
  await page.locator("label.import-mode", { hasText: "Ссылка" }).click();
  await expect(page.getByLabel("Адрес страницы")).toHaveValue(url);
});

test("a slow import shows the long-wait hint and cancelling stops the polls", async ({ page }) => {
  await page.clock.install();
  const polls = await mockJob(page, queued);
  await submitUrl(page);
  await expect(page.getByRole("status")).toHaveText("Открываем страницу…");

  await page.clock.runFor(5_500);
  await expect(page.getByRole("status")).toHaveText("Ещё немного…");
  await expect.poll(() => polls.count).toBeGreaterThan(0);

  await page.getByRole("button", { name: "Отмена" }).click();
  // A cancelled import is not an error and focus returns to the form.
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Начать чтение" })).toBeFocused();
  await expect(page.getByLabel("Адрес страницы")).toHaveValue(url);
  const asked = polls.count;
  await page.clock.runFor(5_000);
  expect(polls.count).toBe(asked);
});

test("the wait is given up after a minute", async ({ page }) => {
  await page.clock.install();
  await mockJob(page, queued);
  await submitUrl(page);
  await expect(page.getByRole("status")).toHaveText("Открываем страницу…");

  await page.clock.fastForward(60_500);

  await expect(page.getByRole("alert")).toContainText("слишком долго");
  await expect(page.getByRole("button", { name: "Начать чтение" })).toBeEnabled();
});

test("a link without a scheme is sent as https", async ({ page }) => {
  let sent = "";
  await page.route("**/api/v1/reader/imports", (route) => {
    sent = route.request().postData() ?? "";
    return route.fulfill({
      status: 422,
      contentType: "application/json",
      body: JSON.stringify({ code: "invalid_url", message: "x" }),
    });
  });
  await submitUrl(page, "docs.python.org/3/");
  await expect(page.getByRole("alert")).toContainText("не похоже на ссылку");
  expect(JSON.parse(sent)).toEqual({ url: "https://docs.python.org/3/" });
  await expect(page.getByRole("button", { name: "Вставить текст" })).toBeVisible();
});

const FAILURES: [string, number, string, string][] = [
  ["413", 413, "{}", "больше 256 КБ"],
  ["429", 429, "{}", "Слишком много запросов"],
  ["502", 502, "bad gateway", "временно недоступен"],
  ["503 without a body", 503, "", "временно недоступен"],
  ["503 without Redis", 503, '{"code":"import_unavailable","message":"x"}', "по ссылке временно"],
  ["504", 504, "", "временно недоступен"],
  ["invalid JSON on 202", 202, "<html>", "Не удалось открыть текст"],
];

for (const [name, status, body, message] of FAILURES) {
  test(`import failure ${name} gives a readable message and a way out`, async ({ page }) => {
    await mockCreate(page, status, body, "text/plain");
    await submitUrl(page);
    await expect(page.getByRole("alert")).toContainText(message);
    await expect(page.getByRole("button", { name: "Вставить текст" })).toBeVisible();
    await expect(page.getByLabel("Адрес страницы")).toHaveValue(url);
  });
}

test("a network failure gives a readable message", async ({ page }) => {
  await page.route("**/api/v1/reader/imports", (route) => route.abort("failed"));
  await submitUrl(page);
  await expect(page.getByRole("alert")).toContainText("Не удалось связаться с сервером");
});

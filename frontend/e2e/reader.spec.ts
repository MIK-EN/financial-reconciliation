import { expect, type Page, test } from "@playwright/test";

// No @types/node in the project: declare the one Node global the upload payload needs.
declare const Buffer: { from(value: string): never };

const TEXT_MODE = "Текст";

async function pickSource(page: Page, name: "Ссылка" | "Текст" | "Файл") {
  // The radio itself is visually hidden; people click its label.
  await page.locator("label.import-mode", { hasText: name }).click();
  await expect(page.getByRole("radio", { name })).toBeChecked();
}

async function pasteAndRead(page: Page, text: string) {
  await page.goto("/");
  await pickSource(page, "Текст");
  await page.getByLabel("Текст на английском").fill(text);
  await page.getByRole("button", { name: "Начать чтение" }).click();
}

function longText(paragraphs: number): string {
  return Array.from(
    { length: paragraphs },
    (_, index) =>
      `Paragraph ${index + 1}. The server returns a list of items. ` +
      "If you omit the optional limit parameter, it returns every available result. ".repeat(4),
  ).join("\n\n");
}

const url = "https://example.test/docs";

test("pasted text opens the reader with prose, code and a way back", async ({ page }) => {
  await pasteAndRead(
    page,
    "Deploy the service.\n\n```\nnpm run build\n```\n\nCall `connect()` before retrying.",
  );

  const article = page.locator("[lang='en'].reader-body");
  await expect(article).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  await expect(page.getByRole("heading", { level: 1 })).not.toHaveAttribute("lang", "en");
  await expect(article.getByText("Deploy", { exact: true })).toBeVisible();
  await expect(page.getByRole("progressbar", { name: "Прогресс чтения" })).toBeVisible();

  const block = article.locator("pre");
  await expect(block).toContainText("npm run build");
  expect(await block.evaluate((el) => getComputedStyle(el).overflowX)).toBe("auto");
  expect(await block.evaluate((el) => getComputedStyle(el).fontFamily)).toMatch(/mono/i);
  await expect(article.locator("code", { hasText: "connect()" })).toBeVisible();
  await expect(article.locator("[data-lemma]", { hasText: "connect()" })).toHaveCount(0);

  await page.getByRole("button", { name: "На главную" }).click();
  await expect(page.getByRole("button", { name: "Начать чтение" })).toBeVisible();
  await expect(page.locator("#hero-title")).toBeFocused();
});

test("the example text opens the reader", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Попробовать на примере" }).click();
  await expect(page.locator("[lang='en'].reader-body")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).not.toHaveText("");
});

test("an empty field keeps the visible label and disables the start button", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("Адрес страницы", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Начать чтение" })).toBeDisabled();
  await pickSource(page, TEXT_MODE);
  await expect(page.getByText("Текст на английском", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Начать чтение" })).toBeDisabled();
});

test("a .txt file is read in the browser and opens the reader", async ({ page }) => {
  await page.goto("/");
  await pickSource(page, "Файл");
  await page.getByLabel("Файл .txt или .md").setInputFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Restart the worker after every deploy."),
  });
  await page.getByRole("button", { name: "Начать чтение" }).click();
  await expect(page.locator("[lang='en'].reader-body")).toContainText("Restart the worker");
});

test("a PDF is refused with a hint to copy the text", async ({ page }) => {
  await page.goto("/");
  await pickSource(page, "Файл");
  await page.getByLabel("Файл .txt или .md").setInputFiles({
    name: "guide.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.4"),
  });
  await expect(page.getByRole("alert")).toContainText("скопируйте текст");
  await expect(page.getByRole("button", { name: "Начать чтение" })).toBeDisabled();
});

test("a failed link import keeps the link and moves focus to the text field", async ({ page }) => {
  await page.route("**/api/v1/reader/extract", (route) =>
    route.fulfill({
      status: 422,
      contentType: "application/json",
      body: JSON.stringify({ code: "not_html", message: "x" }),
    }),
  );
  await page.goto("/");
  await page.getByLabel("Адрес страницы").fill(url);
  await page.getByRole("button", { name: "Начать чтение" }).click();
  await expect(page.getByRole("alert")).toContainText("не веб-страница");

  await page.getByRole("button", { name: "Вставить текст" }).click();
  await expect(page.getByLabel("Текст на английском")).toBeFocused();
  await pickSource(page, "Ссылка");
  await expect(page.getByLabel("Адрес страницы")).toHaveValue(url);
});

test("a truncated import shows the first-part notice", async ({ page }) => {
  await page.route("**/api/v1/reader/extract", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        title: "Big page",
        source_url: url,
        text: "Hello world.",
        text_sha256: "a".repeat(64),
        truncated: true,
        paragraphs: [[{ t: "Hello", lemma: "hello" }, { t: " world.", lemma: null }]],
      }),
    }),
  );
  await page.goto("/");
  await page.getByLabel("Адрес страницы").fill(url);
  await page.getByRole("button", { name: "Начать чтение" }).click();
  await expect(page.getByText("показана первая часть")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Big page" })).toBeVisible();
});

test("a slow import shows progress, then the long-wait hint, and can be cancelled", async ({ page }) => {
  await page.clock.install();
  await page.route("**/api/v1/reader/extract", () => {
    // Never answered: the request stays pending until it is aborted.
  });
  await page.goto("/");
  await page.getByLabel("Адрес страницы").fill(url);
  await page.getByRole("button", { name: "Начать чтение" }).click();
  await expect(page.getByRole("status")).toHaveText("Открываем страницу…");

  await page.clock.fastForward(5_500);
  await expect(page.getByRole("status")).toHaveText("Ещё немного…");

  await page.getByRole("button", { name: "Отмена" }).click();
  await expect(page.getByRole("button", { name: "Отмена" })).toHaveCount(0);
  // A cancelled request is not an error and focus returns to the form.
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Начать чтение" })).toBeFocused();
  await expect(page.getByRole("button", { name: "Начать чтение" })).toBeEnabled();
  await expect(page.getByLabel("Адрес страницы")).toHaveValue(url);
});

test("reading progress and position survive a reload", async ({ page }) => {
  const text = longText(60);
  await pasteAndRead(page, text);
  const bar = page.getByRole("progressbar", { name: "Прогресс чтения" });
  await expect(bar).toHaveAttribute("aria-valuenow", "0");

  await page.locator("[data-paragraph='40']").evaluate((el) => el.scrollIntoView());
  await expect
    .poll(async () => Number(await bar.getAttribute("aria-valuenow")))
    .toBeGreaterThan(40);
  await expect
    .poll(() =>
      page.evaluate(() =>
        Object.entries(localStorage).find(([key]) => key.startsWith("reader:position:"))?.[1],
      ),
    )
    .toBe("40");

  await page.reload();
  await pickSource(page, "Текст");
  await page.getByLabel("Текст на английском").fill(text);
  await page.getByRole("button", { name: "Начать чтение" }).click();
  const paragraph = page.locator("[data-paragraph='40']");
  await expect(paragraph).toBeInViewport();
  await expect
    .poll(async () => Number(await bar.getAttribute("aria-valuenow")))
    .toBeGreaterThan(40);
});

test("the import form works from the keyboard alone", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("radio", { name: "Ссылка" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("radio", { name: "Текст" })).toBeChecked();
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Текст на английском")).toBeFocused();
  await page.keyboard.type("Keyboard only text.");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Начать чтение" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("[lang='en'].reader-body")).toContainText("Keyboard only text.");
});

function mockExtract(page: Page, status: number, body: string, contentType = "application/json") {
  return page.route("**/api/v1/reader/extract", (route) =>
    route.fulfill({ status, contentType, body }),
  );
}

async function submitUrl(page: Page, value = url) {
  await page.goto("/");
  await page.getByLabel("Адрес страницы").fill(value);
  await page.getByRole("button", { name: "Начать чтение" }).click();
}

test("code fences and backticks are markup and are not shown", async ({ page }) => {
  await pasteAndRead(page, "Intro.\n\n```python\nprint(1)\n```\n\nCall `connect()` now.");
  const body = page.locator(".reader-body");
  await expect(body).toContainText("print(1)");
  await expect(body).toContainText("Call connect() now.");
  await expect(body).not.toContainText("```");
  await expect(body).not.toContainText("python");
  await expect(body).not.toContainText("`");
  await expect(body.locator("pre")).toHaveCount(1);
});

test("an identifier or inline code in prose is not a code block", async ({ page }) => {
  await pasteAndRead(page, "Set max_retries and run `npm install` first.\n\n`npm install`\n\nmax_retries");
  await expect(page.locator(".reader-body pre")).toHaveCount(0);
  await expect(page.locator(".reader-body code")).toHaveText([
    "max_retries",
    "npm install",
    "npm install",
    "max_retries",
  ]);
});

test("long identifiers and URLs in prose do not widen a 375px page", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  const long = "a".repeat(120);
  await pasteAndRead(
    page,
    `See https://example.com/${long} or use \`${long}_${long}\` for details.`,
  );
  await expect(page.locator(".reader-body")).toBeVisible();
  const widths = await page.evaluate(() => [
    document.documentElement.scrollWidth,
    document.documentElement.clientWidth,
  ]);
  expect(widths[0]).toBe(widths[1]);
});

test("a link without a scheme is sent as https", async ({ page }) => {
  let sent = "";
  await page.route("**/api/v1/reader/extract", (route) => {
    sent = route.request().postData() ?? "";
    return route.fulfill({
      status: 422,
      contentType: "application/json",
      body: JSON.stringify({ code: "fetch_failed", message: "x" }),
    });
  });
  await submitUrl(page, "docs.python.org/3/");
  await expect(page.getByRole("alert")).toContainText("Не удалось открыть страницу");
  expect(JSON.parse(sent)).toEqual({ kind: "url", url: "https://docs.python.org/3/" });
  await expect(page.getByRole("button", { name: "Вставить текст" })).toBeVisible();
});

test("switching the source forgets the chosen file", async ({ page }) => {
  await page.goto("/");
  await pickSource(page, "Файл");
  await page.getByLabel("Файл .txt или .md").setInputFiles({
    name: "a.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Some text."),
  });
  await expect(page.getByRole("button", { name: "Начать чтение" })).toBeEnabled();
  await pickSource(page, "Текст");
  await pickSource(page, "Файл");
  await expect(page.getByRole("button", { name: "Начать чтение" })).toBeDisabled();
});

test("a stale file read cannot enable the button for a rejected file", async ({ page }) => {
  // Make every read finish late, so the first read outlives the second selection.
  await page.addInitScript(() => {
    const original = FileReader.prototype.readAsText;
    FileReader.prototype.readAsText = function (this: FileReader, blob: Blob) {
      window.setTimeout(() => original.call(this, blob), 400);
    };
  });
  await page.goto("/");
  await pickSource(page, "Файл");
  const input = page.getByLabel("Файл .txt или .md");
  const big = "word ".repeat(40_000); // about 200 KB: slow enough to read late
  await input.setInputFiles({ name: "a.txt", mimeType: "text/plain", buffer: Buffer.from(big) });
  await input.setInputFiles({ name: "b.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF") });
  await expect(page.getByRole("alert")).toContainText("скопируйте текст");
  await page.waitForTimeout(800);
  await expect(page.getByRole("button", { name: "Начать чтение" })).toBeDisabled();
});

test("a file over 256 KB is refused before reading", async ({ page }) => {
  await page.goto("/");
  await pickSource(page, "Файл");
  await page.getByLabel("Файл .txt или .md").setInputFiles({
    name: "big.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("x".repeat(256 * 1024 + 1)),
  });
  await expect(page.getByRole("alert")).toContainText("256 КБ");
  await expect(page.getByRole("button", { name: "Вставить текст" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Начать чтение" })).toBeDisabled();
});

const FAILURES: [string, number, string, string][] = [
  ["413", 413, "{}", "больше 256 КБ"],
  ["429", 429, "{}", "Слишком много запросов"],
  ["502", 502, "bad gateway", "временно недоступен"],
  ["503", 503, "", "временно недоступен"],
  ["504", 504, "", "временно недоступен"],
  ["invalid JSON on 200", 200, "<html>", "Не удалось открыть текст"],
];

for (const [name, status, body, message] of FAILURES) {
  test(`import failure ${name} gives a readable message and a way out`, async ({ page }) => {
    await mockExtract(page, status, body, "text/plain");
    await submitUrl(page);
    await expect(page.getByRole("alert")).toContainText(message);
    await expect(page.getByRole("button", { name: "Вставить текст" })).toBeVisible();
    await expect(page.getByLabel("Адрес страницы")).toHaveValue(url);
  });
}

test("a network failure gives a readable message", async ({ page }) => {
  await page.route("**/api/v1/reader/extract", (route) => route.abort("failed"));
  await submitUrl(page);
  await expect(page.getByRole("alert")).toContainText("Не удалось связаться с сервером");
});

test("a 413 on pasted text still offers the paste field", async ({ page }) => {
  await mockExtract(page, 413, "{}", "text/plain");
  await pasteAndRead(page, "Some text.");
  await expect(page.getByRole("alert")).toContainText("256 КБ");
  await page.getByRole("button", { name: "Вставить текст" }).click();
  await expect(page.getByLabel("Текст на английском")).toBeFocused();
});

test("the sample from the link tab reports a text import, not a page fetch", async ({ page }) => {
  await page.clock.install();
  await page.route("**/api/v1/reader/extract", () => {});
  await page.goto("/");
  await page.getByRole("button", { name: "Попробовать на примере" }).click();
  await expect(page.getByRole("status")).toHaveText("Готовим текст…");
});

test("the status region stays in the page while idle", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("status")).toHaveCount(1);
  await expect(page.getByRole("status")).toHaveText("");
});

test("a short text is fully read and leaves no saved position", async ({ page }) => {
  await pasteAndRead(page, "One short line.");
  await expect(page.getByRole("progressbar", { name: "Прогресс чтения" })).toHaveAttribute(
    "aria-valuenow",
    "100",
  );
  await page.waitForTimeout(300);
  const keys = await page.evaluate(() =>
    Object.keys(localStorage).filter((key) => key.startsWith("reader:position:")),
  );
  expect(keys).toEqual([]);
});

test("the import buttons fit on the first phone screen", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto("/");
  for (const name of ["Начать чтение", "Попробовать на примере"]) {
    const box = await page.getByRole("button", { name }).boundingBox();
    expect(box).not.toBeNull();
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(667);
  }
});

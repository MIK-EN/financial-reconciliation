import { expect, type Locator, type Page, test } from "@playwright/test";

/** What the page-side Translator mock is told: it replaces Chrome's built-in API. */
interface MockOptions {
  /** undefined: the API does not exist; "hang": never answers; "gate": answers on __answerAvailability. */
  availability?: string | "hang";
  /** The model download is held until window.__release() is called. */
  hold?: boolean;
  /** Paragraph text that fails; `failTimes` times (default once). */
  failOnce?: string;
  failTimes?: number;
  /** translate() waits until window.__releaseTranslate() is called. */
  holdTranslate?: boolean;
  /** Makes the translation taller than the original, to catch layout shifts. */
  long?: boolean;
}

interface MockWindow {
  __calls: string[];
  __created: number;
  __destroyed: number;
  __release: () => void;
  __releaseTranslate: () => void;
  __answerAvailability: (status: string) => void;
}

async function mockTranslator(page: Page, options: MockOptions) {
  await page.addInitScript((opts: MockOptions) => {
    const w = window as unknown as MockWindow;
    w.__calls = [];
    w.__created = 0;
    w.__destroyed = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    w.__release = release;
    let releaseTranslate: () => void = () => undefined;
    const translateGate = new Promise<void>((resolve) => {
      releaseTranslate = resolve;
    });
    w.__releaseTranslate = releaseTranslate;
    let answer: (status: string) => void = () => undefined;
    const answered = new Promise<string>((resolve) => {
      answer = resolve;
    });
    w.__answerAvailability = answer;
    if (opts.availability === undefined) return;
    const failed = new Map<string, number>();
    (window as unknown as { Translator: unknown }).Translator = {
      availability: () =>
        opts.availability === "hang"
          ? new Promise(() => undefined)
          : opts.availability === "gate"
            ? answered
            : Promise.resolve(opts.availability),
      async create(config: { monitor?: (target: EventTarget) => void }) {
        w.__created += 1;
        const target = new EventTarget();
        config.monitor?.(target);
        if (opts.hold) {
          const event = new Event("downloadprogress") as Event & { loaded: number };
          event.loaded = 0.47;
          target.dispatchEvent(event);
          await gate;
        }
        return {
          async translate(text: string) {
            w.__calls.push(text);
            if (opts.holdTranslate) await translateGate;
            await new Promise((resolve) => setTimeout(resolve, 30));
            const times = failed.get(text) ?? 0;
            if (opts.failOnce !== undefined && text.includes(opts.failOnce) && times < (opts.failTimes ?? 1)) {
              failed.set(text, times + 1);
              throw new Error("boom");
            }
            return "RU " + (opts.long ? `${text} ${text} ${text}` : text);
          },
          destroy() {
            w.__destroyed += 1;
          },
        };
      },
    };
  }, options);
}

async function readText(page: Page, text: string) {
  await page.goto("/");
  await page.locator("label.import-mode", { hasText: "Текст" }).click();
  await page.getByLabel("Текст на английском").fill(text);
  await page.getByRole("button", { name: "Начать чтение" }).click();
  await expect(page.locator("[lang='en'].reader-body")).toBeVisible();
}

const SHORT = "We deployed the service.\n\nCall `connect()` before retrying.\n\n```\nnpm run build\n```\n\nRestart the worker.";

function longText(paragraphs: number): string {
  return Array.from(
    { length: paragraphs },
    (_, index) => `Paragraph ${index}. The server returns a list of items. `.repeat(6),
  ).join("\n\n");
}

const offer = (page: Page): Locator => page.getByRole("button", { name: "Перевести текст" });
const hide = (page: Page): Locator => page.getByRole("button", { name: "Скрыть перевод" });
const cells = (page: Page): Locator => page.locator(".reader-translation");
const calls = (page: Page): Promise<string[]> => page.evaluate(() => (window as unknown as MockWindow).__calls);
const CHROME_LINE = "Перевод текста доступен в Chrome на компьютере";

test("no Translator API: one column and a calm line about Chrome", async ({ page }) => {
  await mockTranslator(page, {});
  await readText(page, SHORT);
  await expect(page.getByText(CHROME_LINE)).toBeVisible();
  await expect(offer(page)).toHaveCount(0);
  await expect(cells(page)).toHaveCount(0);
  expect(await page.locator(".reader-body").evaluate((el) => getComputedStyle(el).display)).toBe("flex");
});

test("an unavailable pair is treated as no translation", async ({ page }) => {
  await mockTranslator(page, { availability: "unavailable" });
  await readText(page, SHORT);
  await expect(page.getByText(CHROME_LINE)).toBeVisible();
  await expect(offer(page)).toHaveCount(0);
});

test("availability that never answers times out into «unavailable»", async ({ page }) => {
  await mockTranslator(page, { availability: "hang" });
  await readText(page, SHORT);
  // Nothing is promised while it is being checked.
  await expect(offer(page)).toHaveCount(0);
  await expect(page.getByText(CHROME_LINE)).toBeVisible({ timeout: 6000 });
  await expect(cells(page)).toHaveCount(0);
});

test("a downloadable model: button, progress, then two aligned columns", async ({ page }) => {
  await mockTranslator(page, { availability: "downloadable", hold: true });
  await readText(page, SHORT);
  await expect(cells(page)).toHaveCount(0);
  // The model is created only by the click: it needs a user gesture.
  expect(await page.evaluate(() => (window as unknown as MockWindow).__created)).toBe(0);
  await offer(page).click();

  const status = page.getByRole("status").filter({ hasText: "Готовим перевод" });
  await expect(status).toContainText("первый раз до минуты");
  await expect(status).toContainText("40%"); // 47% is announced as 40%: not every event is read out
  await expect(status).not.toContainText("47%");
  await expect(page.getByRole("button", { name: "Отмена" })).toBeFocused();
  await page.evaluate(() => (window as unknown as MockWindow).__release());

  await expect(hide(page)).toBeFocused();
  await expect(cells(page)).toHaveCount(4); // one per paragraph, the code block included
  await expect(page.locator(".reader-translation[lang='ru']").first()).toHaveText(/RU We deployed the service/);
  await expect(page.locator(".reader-translation[lang='ru']").first()).toHaveClass(/muted/);

  const main = await page.locator(".reader-main").boundingBox();
  const original = await page.locator("[data-paragraph='0']").boundingBox();
  const translation = await page.locator("[data-translation='0']").boundingBox();
  expect(main?.width).toBeLessThanOrEqual(1216);
  expect(original && translation && translation.x - original.x > 300).toBe(true);
  // 60/40 with a 1 px divider; rows aligned.
  expect(Math.abs((original?.y ?? 0) - (translation?.y ?? 99))).toBeLessThan(2);
  expect(await page.locator("[data-translation='0']").evaluate((el) => getComputedStyle(el).borderLeftWidth)).toBe("1px");
  const body = await page.locator(".reader-body").boundingBox();
  expect(((translation?.width ?? 0) / (body?.width ?? 1))).toBeCloseTo(0.4, 1);
});

test("cancelling the download returns to one column", async ({ page }) => {
  await mockTranslator(page, { availability: "downloadable", hold: true });
  await readText(page, SHORT);
  await offer(page).click();
  await page.getByRole("button", { name: "Отмена" }).click();
  await expect(offer(page)).toBeFocused();
  await page.evaluate(() => (window as unknown as MockWindow).__release());
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(cells(page)).toHaveCount(0);
  await expect(hide(page)).toHaveCount(0);
});

test("paragraphs are translated lazily as they come near the screen, once each", async ({ page }) => {
  await mockTranslator(page, { availability: "downloadable" });
  await readText(page, longText(40));
  await offer(page).click();
  await expect(page.locator("[data-translation='0']")).toHaveText(/RU Paragraph 0/);
  // Let the queue drain: whatever was going to be asked for has been asked by now.
  await page.waitForTimeout(600);
  const first = (await calls(page)).length;
  expect(first).toBeGreaterThan(0);
  expect(first).toBeLessThan(40);
  await expect(page.locator("[data-translation='39']")).not.toHaveText(/RU/);

  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(page.locator("[data-translation='39']")).toHaveText(/RU Paragraph 39/);
  const after = await calls(page);
  expect(after.length).toBeGreaterThan(first);
  // The cache: scrolling back up asks for nothing again.
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect((await calls(page)).length).toBe(after.length);
  expect(new Set(after).size).toBe(after.length);
});

test("a failed paragraph says so and «Ещё раз» retries only that paragraph", async ({ page }) => {
  await mockTranslator(page, { availability: "downloadable", failOnce: "worker" });
  await readText(page, SHORT);
  await offer(page).click();
  const failed = page.locator("[data-translation='3']");
  await expect(failed).toContainText("Не удалось перевести");
  await expect(page.locator("[data-translation='0']")).toHaveText(/RU We deployed/);
  const before = (await calls(page)).length;
  await failed.getByRole("button", { name: "Ещё раз" }).click();
  await expect(failed).toHaveText(/RU Restart the worker/);
  const all = await calls(page);
  expect(all.length).toBe(before + 1);
  expect(all.filter((text) => text.includes("worker"))).toHaveLength(2);
});

test("code is not translated and its row keeps the alignment", async ({ page }) => {
  await mockTranslator(page, { availability: "downloadable" });
  await readText(page, SHORT);
  await offer(page).click();
  await expect(page.locator("[data-translation='3']")).toHaveText(/RU Restart/);
  const sent = await calls(page);
  expect(sent.some((text) => text.includes("npm run build"))).toBe(false);
  // Inline code stays in its sentence.
  expect(sent.some((text) => text.includes("connect()"))).toBe(true);
  await expect(page.locator("[data-translation='2']")).toHaveText("");
  await expect(page.locator("[data-translation='2']")).toHaveAttribute("aria-hidden", "true");
  await expect(page.locator("pre", { hasText: "npm run build" })).toHaveCount(1);
  const code = await page.locator("[data-paragraph='2']").boundingBox();
  const empty = await page.locator("[data-translation='2']").boundingBox();
  expect(Math.abs((code?.y ?? 0) - (empty?.y ?? 99))).toBeLessThan(2);
});

test("hiding the translation is remembered across a reload", async ({ page }) => {
  await mockTranslator(page, { availability: "available" });
  await readText(page, SHORT);
  // A model that is already there is shown at once (DR4).
  await expect(hide(page)).toBeVisible();
  await expect(page.locator("[data-translation='0']")).toHaveText(/RU We deployed/);
  await hide(page).click();
  await expect(offer(page)).toBeFocused();
  await expect(cells(page)).toHaveCount(0);
  expect(await page.locator(".reader-body").evaluate((el) => getComputedStyle(el).display)).toBe("flex");

  // The pasted text does not survive a reload: only the choice does.
  await page.reload();
  await readText(page, SHORT);
  await expect(offer(page)).toBeVisible();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(cells(page)).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as MockWindow).__created)).toBe(0);

  // Showing it again forgets the choice: the next visit starts translated.
  await offer(page).click();
  await expect(hide(page)).toBeVisible();
  await page.reload();
  await readText(page, SHORT);
  await expect(hide(page)).toBeVisible();
});

test("the translation column has no words to click and adds no tab stops", async ({ page }) => {
  await mockTranslator(page, { availability: "downloadable" });
  await readText(page, SHORT);
  await offer(page).click();
  await expect(page.locator("[data-translation='3']")).toHaveText(/RU Restart/);
  await expect(page.locator(".reader-translation button, .reader-translation [tabindex='0'], .reader-translation [data-word]")).toHaveCount(0);
  await expect(page.locator(".reader-word[tabindex='0']")).toHaveCount(1);

  // A click on a translated word opens nothing.
  await page.locator("[data-translation='0']").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("keyboard: the offer is reachable by Tab and Enter starts the translation", async ({ page }) => {
  await mockTranslator(page, { availability: "downloadable" });
  await readText(page, SHORT);
  for (let step = 0; step < 8; step += 1) {
    if (await offer(page).evaluate((el) => el === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(offer(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(hide(page)).toBeFocused();
  await expect(page.locator("[data-translation='0']")).toHaveText(/RU We deployed/);
  await page.keyboard.press("Enter");
  await expect(offer(page)).toBeFocused();
});

test("the popup opens by the original word in two columns without moving the text", async ({ page }) => {
  await page.route("**/api/v1/reader/dictionary/*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ lemma: "deploy", meanings: [{ translation: "развёртывать", source: "glossary" }] }),
    }),
  );
  await mockTranslator(page, { availability: "downloadable" });
  await readText(page, SHORT);
  await offer(page).click();
  await expect(page.locator("[data-translation='3']")).toHaveText(/RU Restart/);

  const word = page.locator(".reader-body").getByRole("button", { name: "deployed", exact: true });
  const before = await page.locator("[data-paragraph='3']").boundingBox();
  await word.click();
  const popup = page.getByRole("dialog");
  await expect(popup).toBeVisible();
  const wordBox = await word.boundingBox();
  const popupBox = await popup.boundingBox();
  expect((popupBox?.y ?? 0) >= (wordBox?.y ?? 0) + (wordBox?.height ?? 0) - 1).toBe(true);
  expect(await page.locator("[data-paragraph='3']").boundingBox()).toEqual(before);
  await page.keyboard.press("Escape");
  await expect(word).toBeFocused();
});

test("a translation that lands does not move the paragraph being read", async ({ page }) => {
  await mockTranslator(page, { availability: "downloadable", long: true });
  await readText(page, longText(30));
  await page.evaluate(() => document.querySelector("[data-paragraph='12']")?.scrollIntoView({ block: "start" }));
  const probe = () =>
    page.evaluate(() => document.querySelector("[data-paragraph='12']")?.getBoundingClientRect().top ?? 0);
  const top = await probe();
  // A real click would scroll the button into view; this one leaves the reading place alone.
  await offer(page).evaluate((button) => (button as HTMLElement).click());
  await expect(page.locator("[data-translation='12']")).toHaveText(/RU Paragraph 12/);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(Math.abs((await probe()) - top)).toBeLessThan(2);
});

for (const width of [375, 740, 1000]) {
  test(`at ${width} px no translation is offered and nothing is created`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await mockTranslator(page, { availability: "available" });
    await readText(page, SHORT);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(offer(page)).toHaveCount(0);
    await expect(hide(page)).toHaveCount(0);
    await expect(page.getByText(CHROME_LINE)).toHaveCount(0);
    await expect(cells(page)).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as MockWindow).__created)).toBe(0);
  });
}

test("narrowing the window returns to one column", async ({ page }) => {
  await mockTranslator(page, { availability: "available" });
  await readText(page, SHORT);
  await expect(cells(page)).toHaveCount(4);
  await page.setViewportSize({ width: 900, height: 800 });
  await expect(cells(page)).toHaveCount(0);
  await expect(hide(page)).toHaveCount(0);
});

const rafs = (page: Page) =>
  page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

async function mockDictionary(page: Page) {
  await page.route("**/api/v1/reader/dictionary/*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ lemma: "x", meanings: [{ translation: "перевод", source: "glossary" }] }),
    }),
  );
}

const created = (page: Page) => page.evaluate(() => (window as unknown as MockWindow).__created);

test("the progress line stays in the DOM and is a live region", async ({ page }) => {
  await mockTranslator(page, { availability: "downloadable" });
  await readText(page, SHORT);
  await expect(offer(page)).toBeVisible();
  await expect(page.locator(".reader-translate-status[role='status']")).toHaveCount(1);
  await expect(page.locator(".reader-translate-status")).toHaveText("");
});

test("a popup keeps its distance from the word while translations grow the rows above", async ({ page }) => {
  await mockDictionary(page);
  await mockTranslator(page, { availability: "available", holdTranslate: true, long: true });
  await readText(page, longText(30));
  await expect(hide(page)).toBeVisible();
  await page.evaluate(() => document.querySelector("[data-paragraph='12']")?.scrollIntoView({ block: "start" }));
  await expect.poll(async () => (await calls(page)).length).toBeGreaterThan(0);

  const word = page.locator("[data-paragraph='12'] .reader-word").first();
  await word.click();
  const popup = page.getByRole("dialog");
  await expect(popup).toBeVisible();
  const gap = async () => {
    const wordBox = await word.boundingBox();
    const popupBox = await popup.boundingBox();
    return (popupBox?.y ?? 0) - ((wordBox?.y ?? 0) + (wordBox?.height ?? 0));
  };
  const before = await gap();
  await page.evaluate(() => (window as unknown as MockWindow).__releaseTranslate());
  await expect(page.locator("[data-translation='11']")).toHaveText(/RU Paragraph 11/);
  await rafs(page);
  expect(Math.abs((await gap()) - before)).toBeLessThanOrEqual(2);
  const box = await popup.boundingBox();
  const height = await page.evaluate(() => innerHeight);
  expect(box && box.y >= 0 && box.y < height).toBe(true);
});

test("a model that arrives while a word popup is open does not take the focus from it", async ({ page }) => {
  await mockDictionary(page);
  await mockTranslator(page, { availability: "downloadable", hold: true });
  await readText(page, SHORT);
  await offer(page).click();
  await expect(page.getByRole("button", { name: "Отмена" })).toBeFocused();
  await page.locator(".reader-body").getByRole("button", { name: "deployed", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeFocused();
  await page.evaluate(() => (window as unknown as MockWindow).__release());
  await expect(hide(page)).toBeVisible();
  await rafs(page);
  await expect(page.getByRole("dialog")).toBeFocused();
});

test("«Ещё раз» is a keyboard stop; the focus then stays on the paragraph, not on the page", async ({ page }) => {
  await mockTranslator(page, { availability: "downloadable", failOnce: "worker" });
  await readText(page, SHORT);
  await offer(page).click();
  const cell = page.locator("[data-translation='3']");
  const retry = cell.getByRole("button", { name: "Ещё раз" });
  await expect(retry).toBeVisible();
  await expect(cell).toHaveAttribute("lang", "ru");
  for (let step = 0; step < 8; step += 1) {
    if (await retry.evaluate((el) => el === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(retry).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(cell).toHaveText(/RU Restart the worker/);
  await expect(cell).toBeFocused();
});

test("a paragraph that fails twice stops offering «Ещё раз»; the focus stays on it", async ({ page }) => {
  await mockTranslator(page, { availability: "downloadable", failOnce: "worker", failTimes: 2 });
  await readText(page, SHORT);
  await offer(page).click();
  const cell = page.locator("[data-translation='3']");
  await cell.getByRole("button", { name: "Ещё раз" }).click();
  await expect(cell).toHaveText("Абзац слишком длинный для перевода");
  await expect(cell.getByRole("button")).toHaveCount(0);
  await expect(cell).toBeFocused();
  await expect(cell).toHaveAttribute("lang", "ru");
});

test("an availability answer that comes after the timeout still turns the feature on", async ({ page }) => {
  await mockTranslator(page, { availability: "gate" });
  await readText(page, SHORT);
  await expect(page.getByText(CHROME_LINE)).toBeVisible({ timeout: 6000 });
  await page.evaluate(() => (window as unknown as MockWindow).__answerAvailability("downloadable"));
  await expect(offer(page)).toBeVisible();
  await expect(page.getByText(CHROME_LINE)).toHaveCount(0);
  expect(await created(page)).toBe(0);
});

test("hide and show again reuse what is translated: nothing is asked twice", async ({ page }) => {
  await mockTranslator(page, { availability: "downloadable" });
  await readText(page, SHORT);
  await offer(page).click();
  await expect(page.locator("[data-translation='3']")).toHaveText(/RU Restart/);
  const before = (await calls(page)).length;
  await hide(page).click();
  await expect(cells(page)).toHaveCount(0);
  await offer(page).click();
  await expect(page.locator("[data-translation='3']")).toHaveText(/RU Restart/);
  await rafs(page);
  await page.waitForTimeout(300);
  expect((await calls(page)).length).toBe(before);
  // The model is not created again either.
  expect(await created(page)).toBe(1);
});

test("hiding in the middle of the queue starts nothing new; showing again carries on", async ({ page }) => {
  await mockTranslator(page, { availability: "downloadable", holdTranslate: true });
  await readText(page, longText(40));
  await offer(page).click();
  await expect.poll(async () => (await calls(page)).length).toBe(2);
  await hide(page).click();
  await page.evaluate(() => (window as unknown as MockWindow).__releaseTranslate());
  await page.waitForTimeout(600);
  expect((await calls(page)).length).toBe(2);
  await offer(page).click();
  await expect(page.locator("[data-translation='0']")).toHaveText(/RU Paragraph 0/);
  await expect.poll(async () => (await calls(page)).length).toBeGreaterThan(2);
});

test("leaving the reader destroys the translator and drops late results", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await mockTranslator(page, { availability: "available", holdTranslate: true });
  await readText(page, longText(40));
  await expect.poll(async () => (await calls(page)).length).toBe(2);
  await page.getByRole("button", { name: "На главную" }).click();
  await page.evaluate(() => (window as unknown as MockWindow).__releaseTranslate());
  await page.waitForTimeout(600);
  // The two in flight were all that was asked for; nothing is started after the exit.
  expect((await calls(page)).length).toBe(2);
  expect(await page.evaluate(() => (window as unknown as MockWindow).__destroyed)).toBe(await created(page));
  expect(await created(page)).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

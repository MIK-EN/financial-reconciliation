import { expect, type Page, test } from "@playwright/test";

/** The frames of the scene and how long each one stays, a 10 s cycle. */
const FRAMES = [
  ["link", 1800],
  ["text", 2000],
  ["tap", 1500],
  ["translation", 2200],
  ["saved", 2500],
] as const;
const CYCLE = FRAMES.reduce((sum, [, ms]) => sum + ms, 0);
const START = new Date("2026-01-01T00:00:00Z");

const block = (page: Page) => page.getByRole("region", { name: "Как это работает", exact: true });
const scene = (page: Page) => block(page).locator(".how-scene");

const show = (page: Page) => scene(page).evaluate((node) => node.scrollIntoView({ block: "center" }));

async function expectFrame(page: Page, frame: string, playing: boolean) {
  await expect(scene(page)).toHaveAttribute("data-frame", frame);
  await expect(scene(page)).toHaveAttribute("data-playing", String(playing));
}

/** The scene on screen at its first frame, with the clock moved only by the test. */
async function start(page: Page) {
  // Nothing is scheduled with reduced motion, so the clock stops before the first frame.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.install({ time: START });
  await page.goto("/");
  await page.clock.pauseAt(new Date(START.getTime() + 60_000));
  await show(page);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expectFrame(page, "link", true);
}

/** Shows the next frame: the current one stays exactly its own time. */
async function advance(page: Page, from: number) {
  const next = (from + 1) % FRAMES.length;
  await page.clock.runFor(FRAMES[from]![1]);
  await expectFrame(page, FRAMES[next]![0], true);
}

test("the cycle takes from 8 to 12 seconds", () => {
  expect(CYCLE).toBeGreaterThanOrEqual(8_000);
  expect(CYCLE).toBeLessThanOrEqual(12_000);
});

test("the scene stands between the first screen and the example and plays by itself", async ({ page }) => {
  await page.clock.install({ time: START });
  await page.goto("/");
  await show(page);

  const form = await page.getByRole("form", { name: "Импорт текста" }).boundingBox();
  const how = await block(page).boundingBox();
  const example = await page.getByRole("region", { name: "Ваш прогресс Пример" }).boundingBox();
  expect(how!.y).toBeGreaterThan(form!.y + form!.height);
  expect(example!.y).toBeGreaterThanOrEqual(how!.y + how!.height);

  await expect(scene(page)).toHaveAttribute("data-playing", "true");
  for (const [frame] of FRAMES.slice(1)) {
    await page.clock.runFor(2_500);
    await expect(scene(page)).not.toHaveAttribute("data-frame", "link");
    if (frame === "saved") break;
  }
});

test("the frames go from a pasted link to a saved word and start again", async ({ page }) => {
  await start(page);
  const article = scene(page).locator(".how-article-body");
  const popup = scene(page).locator(".how-popup");
  const word = scene(page).locator(".reader-word");
  const counter = scene(page).locator(".account-value");

  await expect(article).toBeHidden();
  await advance(page, 0);
  await expect(article).toBeVisible();
  await expect(popup).toBeHidden();
  await expect(word).not.toHaveClass(/is-open/);
  await advance(page, 1);
  await expect(word).toHaveClass(/is-open/);
  await advance(page, 2);
  await expect(popup).toContainText("бродить");
  await expect(popup.getByText("Сохранить в словарь")).toBeVisible();
  await expect(counter).toHaveText("127");
  await advance(page, 3);
  await expect(popup.getByText("Сохранено")).toBeVisible();
  await expect(popup.getByText("Сохранить в словарь")).toBeHidden();
  await expect(word).toHaveClass(/is-saved/);
  // The pressed background would hide the «saved» underline.
  await expect(word).not.toHaveClass(/is-open/);
  await expect(counter).toHaveText("128");
  await advance(page, 4);
  await expect(counter).toHaveText("127");
});

test("pause freezes the frame and «Продолжить» goes on", async ({ page }) => {
  await start(page);
  await advance(page, 0);

  await block(page).getByRole("button", { name: "Пауза" }).click();
  await expectFrame(page, "text", false);
  await page.clock.runFor(CYCLE * 3);
  await expectFrame(page, "text", false);

  await block(page).getByRole("button", { name: "Продолжить" }).click();
  await expectFrame(page, "text", true);
  await advance(page, 1);
});

test("the scene stands while it is off the screen", async ({ page }) => {
  await start(page);
  await advance(page, 0);

  await page.getByRole("contentinfo").scrollIntoViewIfNeeded();
  await expectFrame(page, "text", false);
  await page.clock.runFor(CYCLE * 3);
  await expectFrame(page, "text", false);

  await show(page);
  await expectFrame(page, "text", true);
  // Only one timer is left after coming back.
  await advance(page, 1);
});

test("the scene stands while the tab is hidden", async ({ page }) => {
  await start(page);
  const setVisibility = (state: string) =>
    page.evaluate((value) => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => value });
      document.dispatchEvent(new Event("visibilitychange"));
    }, state);

  await setVisibility("hidden");
  await expectFrame(page, "link", false);
  await page.clock.runFor(CYCLE * 3);
  await expectFrame(page, "link", false);

  await setVisibility("visible");
  await expectFrame(page, "link", true);
  await advance(page, 0);
});

test("with reduced motion the final frame stands and there is nothing to pause", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.install({ time: START });
  await page.goto("/");
  await show(page);

  await expectFrame(page, "saved", false);
  await page.clock.runFor(CYCLE * 2);
  await expectFrame(page, "saved", false);
  await expect(scene(page).locator(".account-value")).toHaveText("128");
  await expect(block(page).getByRole("button")).toHaveCount(0);
});

test("the scene cannot be clicked or focused and is described once in words", async ({ page }) => {
  const requests: string[] = [];
  await start(page);
  await page.waitForLoadState("networkidle");
  page.on("request", (request) => requests.push(request.url()));

  const focusable = "a[href], button, input, select, textarea, summary, [tabindex], [contenteditable]";
  await expect(scene(page).locator(focusable)).toHaveCount(0);
  await expect(scene(page)).toHaveAttribute("aria-hidden", "true");
  await expect(scene(page)).toHaveAttribute("inert", "");
  await expect(scene(page)).toHaveCSS("pointer-events", "none");
  await expect(block(page).getByText(/Вставьте ссылку/)).toHaveCount(1);
  await expect(block(page).locator("[aria-live]")).toHaveCount(0);

  // The last control of the first screen.
  await page.getByRole("button", { name: "Попробовать на примере" }).focus();
  const pause = block(page).getByRole("button", { name: "Пауза" });
  for (let step = 0; step < 5; step += 1) {
    await page.keyboard.press("Tab");
    if (await pause.evaluate((button) => button === document.activeElement)) break;
  }
  await expect(pause).toBeFocused();

  for (let index = 0; index < FRAMES.length; index += 1) await page.clock.runFor(FRAMES[index]![1]);
  expect(requests.filter((url) => new URL(url).pathname.startsWith("/api/"))).toEqual([]);
});

for (const width of [1440, 768, 375, 320]) {
  test(`at ${width} px every frame has the same height and nothing overflows`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await start(page);
    await page.evaluate(() => document.fonts.ready);

    const heights: number[] = [];
    for (let index = 0; index < FRAMES.length; index += 1) {
      heights.push((await block(page).boundingBox())!.height);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      expect(await scene(page).evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
      await advance(page, index);
    }
    expect(new Set(heights).size, `heights: ${heights.join(", ")}`).toBe(1);
  });
}

test("a browser without IntersectionObserver still gets the home page", async ({ page }) => {
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, "IntersectionObserver");
  });
  await page.goto("/");

  await expect(page.getByRole("form", { name: "Импорт текста" })).toBeVisible();
  await expect(scene(page)).toHaveAttribute("data-playing", "true");
});

test("on a phone the scene keeps its smaller padding", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto("/");
  await expect(scene(page)).toHaveCSS("padding-left", "16px");
});

import { expect, type Page, test } from "@playwright/test";
import { createAccount, uniqueName } from "./account-api-helper";

const HEADING = "Английские статьи — в ваш банк знаний";
const SUBTITLE =
  "Добавьте ссылку, текст или файл, читайте с переводом по нажатию и сохраняйте новые слова. " +
  "Всё накопленное остаётся с вами.";
const SIZES = [
  { width: 1440, height: 900 },
  { width: 375, height: 812 },
];

const mainNav = (page: Page) => page.getByRole("navigation", { name: "Основная навигация" });

const scrollWidth = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth);

async function importPastedText(page: Page, text: string) {
  await page.locator("label.import-mode", { hasText: "Текст" }).click();
  await page.getByLabel("Текст на английском").fill(text);
  await page.getByRole("button", { name: "Начать чтение" }).click();
  await expect(page.locator("[lang='en'].reader-body")).toContainText(text);
}

test("the home page is the header, the first screen with the form, the animation, the example and the footer", async ({ page }) => {
  await page.goto("/");

  await expect(page.getByRole("heading", { level: 1 })).toHaveText(HEADING);
  await expect(page.locator("mark")).toHaveText("банк знаний");
  await expect(page.getByText(SUBTITLE, { exact: true })).toBeVisible();
  await expect(page.getByRole("form", { name: "Импорт текста" })).toBeVisible();
  await expect(page.getByRole("heading")).toHaveText([
    HEADING,
    "Как это работает",
    "Ваш прогресс Пример",
    "Активность",
    "Мои слова",
    "Мои статьи",
  ]);
  await expect(page.getByText(/подбор/i)).toHaveCount(0);
  await expect(mainNav(page).getByRole("link", { name: "Тренажёр" })).toHaveAttribute("href", "/trainer");
  await expect(mainNav(page).locator("a[href^='#']")).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Открыть тренажёр/ })).toHaveCount(0);
  await expect(page.getByRole("contentinfo")).toContainText("учебный проект");
});

test("the page title and descriptions speak to every reader of English", async ({ page }) => {
  await page.goto("/");

  await expect(page).toHaveTitle("English for Developers: английские статьи — в ваш банк знаний");
  for (const selector of ["meta[name='description']", "meta[property='og:title']", "meta[property='og:description']"]) {
    const content = await page.locator(selector).getAttribute("content");
    expect(content).not.toMatch(/документаци|разработчик/i);
  }
});

test("a modified click on the brand opens the home page in a new tab", async ({ page, context }) => {
  await page.goto("/");
  const opened = context.waitForEvent("page");
  await mainNav(page)
    .getByRole("link", { name: "English for Developers" })
    .click({ modifiers: ["ControlOrMeta"] });
  await (await opened).close();
});

for (const width of [375, 320]) {
  test(`at ${width} px no heading line starts with the dash`, async ({ page }) => {
    await page.setViewportSize({ width, height: 812 });
    await page.goto("/");
    await page.evaluate(() => document.fonts.ready);

    const offset = await page.getByRole("heading", { level: 1 }).evaluate((title) => {
      const text = title.firstChild as Text;
      const range = document.createRange();
      const at = text.data.indexOf("—");
      range.setStart(text, at);
      range.setEnd(text, at + 1);
      return range.getBoundingClientRect().left - title.getBoundingClientRect().left;
    });

    expect(offset).toBeGreaterThan(0);
  });
}

test("on a 320 px phone the signed-in header keeps its side margins", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await createAccount(page.request, uniqueName("land"));
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Кабинет" })).toBeVisible();

  const box = await mainNav(page).boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(8);
  expect(box!.x + box!.width).toBeLessThanOrEqual(312);
});

for (const size of SIZES) {
  test(`at ${size.width} px the marker stays inside its own line of the heading`, async ({ page }) => {
    await page.setViewportSize(size);
    await page.goto("/");
    await expect(page.locator("mark")).toBeVisible();
    await page.evaluate(() => document.fonts.ready);

    const geometry = await page.locator("mark").evaluate((mark) => {
      const title = mark.closest("h1") as HTMLElement;
      const box = mark.getBoundingClientRect();
      const top = title.getBoundingClientRect().top;
      const line = parseFloat(getComputedStyle(title).lineHeight);
      const index = Math.floor((box.top + box.height / 2 - top) / line);
      return {
        rects: mark.getClientRects().length,
        lines: title.getBoundingClientRect().height / line,
        above: box.top - (top + index * line),
        below: top + (index + 1) * line - box.bottom,
      };
    });

    expect(geometry.rects, "the marker is not split between lines").toBe(1);
    expect(geometry.above, "reaches into the line above").toBeGreaterThanOrEqual(0);
    expect(geometry.below, "reaches into the line below").toBeGreaterThanOrEqual(0);
    // The marked words do not stretch their line either.
    expect(Math.abs(geometry.lines - Math.round(geometry.lines))).toBeLessThan(0.05);
  });
}

test("on a 375 px phone the header keeps the trainer for a guest and a signed-in user", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  await expect(mainNav(page).getByRole("link", { name: "Тренажёр" })).toBeInViewport({ ratio: 1 });
  await expect(mainNav(page).getByRole("button", { name: "Войти через Telegram" })).toBeInViewport({ ratio: 1 });
  expect(await scrollWidth(page)).toBe(375);

  await createAccount(page.request, uniqueName("land"));
  await page.reload();
  await expect(mainNav(page).getByRole("link", { name: "Тренажёр" })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("link", { name: "Кабинет" })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "Выйти" })).toBeInViewport({ ratio: 1 });
  expect(await scrollWidth(page)).toBe(375);
});

test("a guest imports a text from the home page", async ({ page }) => {
  await page.goto("/");
  await importPastedText(page, "The library opens at nine.");
});

test("a signed-in user imports a text from the home page", async ({ page }) => {
  await createAccount(page.request, uniqueName("land"));
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Кабинет" })).toBeVisible();
  await importPastedText(page, "The library opens at nine.");
});

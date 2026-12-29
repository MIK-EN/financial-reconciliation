import { expect, type Page, test } from "@playwright/test";
import { createAccount, uniqueName } from "./account-api-helper";

const showcase = (page: Page) => page.getByRole("region", { name: "Ваш прогресс Пример", exact: true });

/** Path and query of every API request the page makes. */
function apiRequests(page: Page): string[] {
  const seen: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/")) seen.push(url.pathname + url.search);
  });
  return seen;
}

async function expectExample(page: Page) {
  const block = showcase(page);
  await expect(block).toBeVisible();
  await expect(block.getByText("Пример", { exact: true })).toBeVisible();
  await expect(block.locator(".account-stats .card")).toHaveCount(4);
  await expect(block.getByRole("heading", { level: 3, name: "Активность" })).toBeVisible();
  await expect(block.getByRole("img", { name: "Активность по дням" })).toBeVisible();
  await expect(block.getByRole("list", { name: "Мои слова" }).getByRole("listitem")).toHaveCount(3);
  await expect(block.getByRole("list", { name: "Мои статьи" }).getByRole("listitem")).toHaveCount(2);
}

test("a guest sees the example of progress below the first screen, without requests for it", async ({ page }) => {
  const requests = apiRequests(page);
  await page.goto("/");
  await page.waitForLoadState("networkidle");

  await expectExample(page);
  const form = await page.getByRole("form", { name: "Импорт текста" }).boundingBox();
  const block = await showcase(page).boundingBox();
  expect(block!.y).toBeGreaterThan(form!.y + form!.height);
  expect(requests.filter((path) => /\/(reader|account)\//.test(path))).toEqual([]);
});

test("a signed-in user sees the same example, and nothing of theirs is requested for it", async ({ page }) => {
  await createAccount(page.request, uniqueName("show"));
  const requests = apiRequests(page);
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Кабинет" })).toBeVisible();
  await page.waitForLoadState("networkidle");

  await expectExample(page);
  expect(requests.filter((path) => path.includes("/account/stats"))).toEqual([]);
  // «Продолжить» and «На сегодня» of the first screen read the articles and the due words only.
  const reader = requests.filter((path) => path.includes("/reader/"));
  expect(new Set(reader)).toEqual(new Set(["/api/v1/reader/documents", "/api/v1/reader/words?due=today"]));
});

test("Tab goes past the example without stopping inside it", async ({ page }) => {
  await page.goto("/");
  await expectExample(page);

  const focusable = "a[href], button, input, select, textarea, summary, [tabindex], [contenteditable]";
  await expect(showcase(page).locator(focusable)).toHaveCount(0);

  await page.getByRole("button", { name: "Начать чтение" }).focus();
  const footerLink = page.getByRole("link", { name: "Наверх" });
  for (let step = 0; step < 20; step += 1) {
    await page.keyboard.press("Tab");
    expect(await showcase(page).evaluate((block) => block.contains(document.activeElement))).toBe(false);
    if (await footerLink.evaluate((link) => link === document.activeElement)) return;
  }
  throw new Error("Tab never reached the footer");
});

for (const width of [1440, 1101, 1024, 721, 375, 320]) {
  test(`at ${width} px the example fits the page and the heatmap fits its card`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    await expect(showcase(page)).toBeVisible();

    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    const overflow = await showcase(page)
      .locator(".account-activity")
      .evaluate((card) => card.scrollWidth - card.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
}

import { expect, type Page, test } from "@playwright/test";
import { createAccount, uniqueName } from "./account-api-helper";

declare const process: { env: Record<string, string | undefined> };

// The server built without VITE_LEGACY_FEATURES: what the site ships.
const ORIGIN = `http://127.0.0.1:${process.env.E2E_MENTOR_FRONTEND_PORT ?? "5373"}`;
const BLOCKS = [
  "Быстро подключайтесь к звонку с вашим ментором",
  "Общая доска для занятий всегда под рукой",
  "Получайте карточки для заучивания от преподавателя",
];
const CABINET_PATHS = ["/api/v1/context", "/api/v1/account/profile", "/api/v1/account/learning", "/api/v1/account/learning/cards"];
const DOCUMENT = "00000000-0000-4000-8000-000000000001";

test.use({ baseURL: ORIGIN });

const mainNav = (page: Page) => page.getByRole("navigation", { name: "Основная навигация" });
const main = (page: Page) => page.getByRole("main");
const signUp = (page: Page) => createAccount(page.request, uniqueName("mentor"), { origin: ORIGIN });
const scrollWidth = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth);

/** Every API path the page asks for from now on. */
function watchApi(page: Page): string[] {
  const paths: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/")) paths.push(pathname);
  });
  return paths;
}

async function expectHome(page: Page) {
  await expect(page.getByRole("heading", { level: 2 })).toHaveText(BLOCKS);
  await expect(page).toHaveURL((url) => url.pathname === "/");
}

test("a guest sees the three blocks and a sign-in button, nothing of the old home page", async ({ page }) => {
  const paths = watchApi(page);
  await page.goto("/");

  await expectHome(page);
  await expect(page.locator("h1#hero-title")).toBeVisible();
  await expect(page.getByRole("form")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Тренажёр" })).toHaveCount(0);
  await expect(page.getByText("Как это работает")).toHaveCount(0);
  await expect(page.getByText("Ваш прогресс")).toHaveCount(0);
  await expect(mainNav(page).getByRole("button", { name: "Войти", exact: true })).toBeVisible();
  expect(new Set(paths)).toEqual(new Set(["/api/v1/context"]));

  await main(page).getByRole("button", { name: "Войти", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Войти", exact: true })).toBeVisible();
});

test("a signed-in user goes to the cabinet from the home page", async ({ page }) => {
  await signUp(page);
  const paths = watchApi(page);
  await page.goto("/");
  await expectHome(page);
  await expect(page.getByText(/Продолжить|На сегодня/)).toHaveCount(0);
  await expect(main(page).getByRole("button", { name: "Войти" })).toHaveCount(0);

  await main(page).getByRole("link", { name: "Перейти в кабинет" }).click();

  await expect(page).toHaveURL(/\/account$/);
  await expect(page.getByRole("heading", { name: "Личный кабинет" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Ваш код ученика" })).toBeVisible();
  await expect(page.getByText("У вас пока нет преподавателя.")).toBeVisible();
  expect(new Set(paths)).toEqual(new Set(CABINET_PATHS));
});

for (const address of ["/trainer", "/review", `/read/${DOCUMENT}`]) {
  test(`${address.split("/")[1]} opens the home page, also after a reload`, async ({ page }) => {
    await signUp(page);
    const paths = watchApi(page);

    await page.goto(address);
    await expectHome(page);
    await page.reload();
    await expectHome(page);

    expect(new Set(paths)).toEqual(new Set(["/api/v1/context"]));
  });
}

test("going back to a hidden address opens the home page", async ({ page }) => {
  await signUp(page);
  await page.goto("/");
  await expectHome(page);

  for (const [state, address] of [
    [{ screen: "review", documentId: null }, "/review"],
    [{ screen: "read" }, `/read/${DOCUMENT}`],
    [null, "/trainer"],
  ] as const) {
    await page.evaluate(
      ([entry, path]) => {
        window.history.pushState(entry, "", path);
        window.history.pushState({ screen: "home" }, "", "/");
        window.history.back();
      },
      [state, address] as const,
    );
    await expectHome(page);
  }
});

test("the cabinet keeps the email, the code and the sign-out, and asks only for its own data", async ({ page }) => {
  await signUp(page);
  // This server runs without email sign-in: only the offer itself is needed here.
  await page.route("**/api/v1/context", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ json: { ...(await response.json()), email_auth_enabled: true } });
  });
  const paths = watchApi(page);
  await page.goto("/account?cards=textbook");

  await expect(page.getByRole("heading", { name: "Личный кабинет" })).toBeVisible();
  await expect(page.getByRole("heading")).toHaveText([
    "Личный кабинет",
    "Добавьте почту",
    "Занятия",
    "Карточки для заучивания",
    "Ваш код ученика",
  ]);
  await expect(page.getByText("У вас пока нет преподавателя.")).toBeVisible();
  await expect(page.getByRole("link", { name: /тренажёр/i })).toHaveCount(0);
  expect(new Set(paths)).toEqual(new Set(CABINET_PATHS));

  await page.getByRole("button", { name: "Выйти" }).click();
  await expectHome(page);
  await expect(mainNav(page).getByRole("button", { name: "Войти", exact: true })).toBeVisible();
});

test("at 375 px the home page and the cabinet do not scroll sideways", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  await expectHome(page);
  await page.evaluate(() => document.fonts.ready);
  expect(await scrollWidth(page)).toBe(375);

  await signUp(page);
  await page.reload();
  await expect(main(page).getByRole("link", { name: "Перейти в кабинет" })).toBeVisible();
  expect(await scrollWidth(page)).toBe(375);
  await page.goto("/account");
  await expect(page.getByRole("button", { name: "Скопировать" })).toBeVisible();
  expect(await scrollWidth(page)).toBe(375);
});

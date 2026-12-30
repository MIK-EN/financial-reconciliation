import { expect, type Page, test } from "@playwright/test";

// The real Telegram popup cannot run in CI, so the official library and the two
// Telegram endpoints are replaced. The backend contract itself is covered by the
// PostgreSQL integration tests; here we check the browser flow around it.

const LIBRARY = "https://oauth.telegram.org/js/telegram-login.js*";

const FAKE_LIBRARY = `
  window.Telegram = { Login: { auth(options, callback) {
    window.__telegramOptions = options;
    callback(window.__telegramResult || { id_token: "e2e-id-token" });
  } } };
`;

async function enableTelegram(
  page: Page,
): Promise<{ nonceRequests: () => number }> {
  let nonces = 0;
  await page.route("**/api/v1/auth/telegram/nonce", async (route) => {
    nonces += 1;
    await route.fulfill({
      json: { nonce: `e2e-nonce-${nonces}`, client_id: "123456789" },
    });
  });
  await page.route(LIBRARY, (route) =>
    route.fulfill({ contentType: "text/javascript", body: FAKE_LIBRARY }),
  );
  return { nonceRequests: () => nonces };
}

test("first Telegram login sends the token, nonce and no run, and opens the account", async ({ page }) => {
  await enableTelegram(page);
  let signedIn = false;
  const account = {
    user_id: "00000000-0000-4000-8000-000000000001",
    username: null,
    csrf_token: "e2e-auth-csrf",
    expires_at: "2030-01-01T00:00:00Z",
  };
  await page.route("**/api/v1/context", async (route) => {
    const response = await route.fetch();
    const context = await response.json();
    await route.fulfill({ json: { ...context, account: signedIn ? account : null } });
  });
  await page.route("**/api/v1/auth/telegram", async (route) => {
    expect(route.request().postDataJSON()).toEqual({ id_token: "e2e-id-token", run_id: null });
    signedIn = true;
    await route.fulfill({ status: 201, json: account });
  });
  await page.route("**/api/v1/account/stats", (route) => route.fulfill({ json: {
    timezone: "UTC", trainer_solved: 0, trainer_correct: 0,
    active_days: 1, current_streak: 1, days: [{ date: "2026-12-08", count: 1 }],
  } }));
  await page.route("**/api/v1/auth/logout", async (route) => {
    signedIn = false;
    await route.fulfill({ status: 204 });
  });
  await page.goto("/");
  await page.getByRole("navigation", { name: "Основная навигация" }).getByRole("button", { name: "Войти", exact: true }).click();
  await page.getByRole("button", { name: "Войти через Telegram", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Личный кабинет" })).toBeVisible();
  expect(await page.evaluate(() => (window as any).__telegramOptions)).toEqual({
    client_id: 123456789,
    nonce: "e2e-nonce-1",
    scope: [],
    lang: "ru",
  });
  await page.reload();
  await expect(page.getByRole("heading", { name: "Личный кабинет" })).toBeVisible();
  // The main page must retain an entry back into the account.
  await page.getByRole("link", { name: "English for Developers" }).click();
  await page.getByRole("link", { name: "Кабинет", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Личный кабинет" })).toBeVisible();
  await page.getByRole("button", { name: "Выйти", exact: true }).click();
  await expect(page.getByRole("navigation", { name: "Основная навигация" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Основная навигация" }).getByRole("button", { name: "Войти", exact: true })).toBeVisible();
});

test("closing the Telegram popup leaves the form without an error", async ({
  page,
}) => {
  await enableTelegram(page);
  await page.addInitScript(() => {
    (window as any).__telegramResult = { error: "popup_closed" };
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Войти" }).first().click();

  await page.getByRole("button", { name: "Войти через Telegram" }).click();

  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByLabel("Логин")).toBeVisible();
});

test("desktop landing navigation shows the sign-in label and icon", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");

  const nav = page.getByRole("navigation", { name: "Основная навигация" });
  const signIn = nav.getByRole("button", { name: "Войти", exact: true });
  await expect(signIn).toHaveCount(1);
  await expect(signIn).toBeVisible();
  expect((await signIn.innerText()).trim()).toBe("Войти");
  await expect(signIn.locator("svg")).toBeAttached();

  const buttonBox = await signIn.boundingBox();
  const trainerBox = await nav
    .getByRole("link", { name: "Тренажёр" })
    .boundingBox();
  expect(buttonBox).not.toBeNull();
  expect(trainerBox).not.toBeNull();
  expect(buttonBox!.x).toBeGreaterThan(trainerBox!.x);
});

test("phone landing navigation shows the sign-in button inside the screen", async ({
  page,
}) => {
  const width = 375;
  await page.setViewportSize({ width, height: 812 });
  await page.goto("/");

  const nav = page.getByRole("navigation", { name: "Основная навигация" });
  const signIn = nav.getByRole("button", { name: "Войти", exact: true });
  await expect(signIn).toBeVisible();
  const buttonBox = await signIn.boundingBox();
  expect(buttonBox).not.toBeNull();
  expect(buttonBox!.x).toBeGreaterThanOrEqual(0);
  expect(buttonBox!.x + buttonBox!.width).toBeLessThanOrEqual(width);
  expect((await signIn.innerText()).trim()).toBe("Войти");
  await expect(signIn.locator("svg")).toBeAttached();
});

test("landing Telegram sign-in opens the login form with Telegram enabled", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await enableTelegram(page);
  await page.goto("/");

  const nav = page.getByRole("navigation", { name: "Основная навигация" });
  await nav.getByRole("button", { name: "Войти", exact: true }).click();

  await expect(
    page.getByRole("heading", { name: "Войти", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Войти через Telegram" }),
  ).toBeEnabled();
});

test("landing Telegram sign-in opens the password form when Telegram is not configured", async ({
  page,
}) => {
  await page.goto("/");

  const nav = page.getByRole("navigation", { name: "Основная навигация" });
  const [nonceResponse] = await Promise.all([
    page.waitForResponse((response) =>
      response.url().endsWith("/auth/telegram/nonce"),
    ),
    nav.getByRole("button", { name: "Войти", exact: true }).click(),
  ]);

  expect(nonceResponse.status()).toBe(404);
  await expect(page.getByLabel("Логин")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Войти через Telegram" }),
  ).toHaveCount(0);
});

import { expect, type Page, test } from "@playwright/test";
import { createAccount, PASSWORD, uniqueName } from "./account-api-helper";

declare const process: { env: Record<string, string | undefined> };

// The shipped site (no VITE_LEGACY_FEATURES): signing in and the email of the new cabinet.
const ORIGIN = `http://127.0.0.1:${process.env.E2E_MENTOR_FRONTEND_PORT ?? "5373"}`;

test.use({ baseURL: ORIGIN });

const cabinet = (page: Page) => page.getByRole("heading", { name: "Личный кабинет" });
const offer = (page: Page) => page.getByRole("heading", { name: "Добавьте почту" });

/** The server runs without email sign-in: the offer and its two calls are answered here. */
async function offerEmail(page: Page, start: { status: number; json: object }) {
  await page.route("**/api/v1/context", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ json: { ...(await response.json()), email_auth_enabled: true } });
  });
  await page.route("**/api/v1/account/email/start", (route) => route.fulfill(start));
  await page.route("**/api/v1/account/email/confirm", (route) =>
    route.fulfill({ json: { email: "student@example.com" } }),
  );
  await createAccount(page.request, uniqueName("mail"), { origin: ORIGIN });
  await page.goto("/account");
  await page.getByRole("button", { name: "Добавить почту" }).click();
  await page.getByLabel("Email", { exact: true }).fill("student@example.com");
  await page.getByRole("button", { name: "Получить код" }).click();
}

test("signing in with a password opens the cabinet", async ({ page, request }) => {
  const username = uniqueName("signin");
  await createAccount(request, username, { origin: ORIGIN });

  await page.goto("/");
  await page.getByRole("main").getByRole("button", { name: "Войти", exact: true }).click();
  await page.getByLabel("Логин").fill(username);
  await page.getByLabel("Пароль", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Войти", exact: true }).click();

  await expect(cabinet(page)).toBeVisible();
  await expect(page.getByText(username)).toBeVisible();
});

test("an added email removes the offer", async ({ page }) => {
  await offerEmail(page, { status: 202, json: { expires_in: 900, resend_after: 60 } });
  await page.getByLabel("Код из письма").fill("123456");
  await page.getByRole("button", { name: "Подтвердить" }).click();

  await expect(offer(page)).toHaveCount(0);
  await expect(cabinet(page)).toBeVisible();
});

test("an ended session found while adding an email asks to sign in", async ({ page }) => {
  await offerEmail(page, {
    status: 401,
    json: { code: "authentication_required", message: "Authentication is required", request_id: "e2e" },
  });

  await expect(page.getByRole("heading", { name: "Войти", exact: true })).toBeVisible();
  await expect(cabinet(page)).toHaveCount(0);
});

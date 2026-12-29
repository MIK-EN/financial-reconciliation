import { expect, type Page, test } from "@playwright/test";
import { createAccount, PASSWORD, uniqueName } from "./account-api-helper";

const cabinet = (page: Page) => page.getByRole("heading", { name: "Личный кабинет" });
const submit = (page: Page) => page.getByRole("button", { name: "Войти", exact: true });

async function fillSignIn(page: Page): Promise<string> {
  const username = uniqueName("rec");
  await createAccount(page.request, username);
  await page.context().clearCookies();
  await page.goto("/account");
  await page.getByLabel("Логин").fill(username);
  await page.getByLabel("Пароль").fill(PASSWORD);
  return username;
}

test("a network failure on sign-in keeps the fields and the retry succeeds", async ({ page }) => {
  let attempt = 0;
  await page.route("**/api/v1/auth/login", async (route) => {
    attempt += 1;
    if (attempt === 1) await route.abort("failed");
    else await route.continue();
  });
  const username = await fillSignIn(page);
  await submit(page).click();

  await expect(page.getByRole("alert")).toContainText("Не удалось связаться с сервером");
  await expect(page.getByLabel("Логин")).toHaveValue(username);
  await submit(page).click();
  await expect(cabinet(page)).toBeVisible();
});

for (const { status, text } of [
  { status: 503, text: "Сервис временно недоступен" },
  { status: 500, text: "Не удалось выполнить действие" },
]) {
  test(`${status} on sign-in shows a message and the retry succeeds`, async ({ page }) => {
    let attempt = 0;
    await page.route("**/api/v1/auth/login", async (route) => {
      attempt += 1;
      if (attempt === 1) await route.fulfill({ status, json: { code: "unavailable", message: "x" } });
      else await route.continue();
    });
    await fillSignIn(page);
    await submit(page).click();

    await expect(page.getByRole("alert")).toContainText(text);
    await submit(page).click();
    await expect(cabinet(page)).toBeVisible();
  });
}

test("a failed sign-out keeps the user in the cabinet and says why", async ({ page }) => {
  await createAccount(page.request, uniqueName("out"));
  await page.route("**/api/v1/auth/logout", (route) =>
    route.fulfill({ status: 503, json: { code: "unavailable", message: "x" } }),
  );
  await page.goto("/account");
  await page.getByRole("button", { name: "Выйти" }).click();

  await expect(page.getByRole("alert")).toContainText("Сервис временно недоступен");
  await expect(cabinet(page)).toBeVisible();
});

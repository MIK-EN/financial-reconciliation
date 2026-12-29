import { expect, type Page, test } from "@playwright/test";
import { createAccount, uniqueName } from "./account-api-helper";

const landingHeading = (page: Page) => page.getByRole("heading", { name: /Читайте документацию/ });
const logo = (page: Page) =>
  page.getByRole("banner").getByRole("link", { name: "English for Developers", exact: true });
const landingLogin = (page: Page) =>
  page.getByRole("navigation", { name: "Основная навигация" }).getByRole("button", { name: "Войти через Telegram" });
const cabinetHeading = (page: Page) => page.getByRole("heading", { name: "Личный кабинет" });

test("the old /onboarding address opens the home page", async ({ page }) => {
  await page.goto("/onboarding");

  await expect(landingHeading(page)).toBeVisible();
  await expect(page).toHaveURL((url) => url.pathname === "/");
  await expect(page.getByText(/подбор/i)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Подобрать сложность" })).toHaveCount(0);
});

test("/onboarding opens the home page for a signed-in user too", async ({ page }) => {
  await createAccount(page.request, uniqueName("onb"));
  await page.goto("/onboarding");

  await expect(landingHeading(page)).toBeVisible();
  await expect(page).toHaveURL((url) => url.pathname === "/");
});

test("canceling the landing sign-in returns to the landing", async ({ page }) => {
  await page.goto("/");
  await landingLogin(page).click();
  await expect(page.getByRole("heading", { name: "Войти", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Отмена", exact: true }).click();
  await expect(landingHeading(page)).toBeVisible();
});

test("the cabinet logo goes home, Back and Forward switch, sign-in is not offered twice", async ({ page }) => {
  await createAccount(page.request, uniqueName("nav"));
  await page.goto("/account");
  await expect(page.getByRole("heading", { name: "Мои статьи" })).toBeVisible();

  await logo(page).click();
  await expect(landingHeading(page)).toBeVisible();
  await expect(page).toHaveURL((url) => url.pathname === "/");
  await expect(landingLogin(page)).toHaveCount(0);

  await page.goBack();
  await expect(cabinetHeading(page)).toBeVisible();
  await expect(page).toHaveURL((url) => url.pathname === "/account");

  await page.goForward();
  await expect(landingHeading(page)).toBeVisible();
});

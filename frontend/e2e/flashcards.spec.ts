import { expect, test, type Page } from "@playwright/test";

async function signedIn(page: Page, userId = "student") {
  await page.route("**/api/v1/account/stats", (route) => route.fulfill({ json: {
    timezone: "UTC", selected_level: null, trainer_solved: 0, trainer_correct: 0,
    active_days: 0, current_streak: 0, days: [{ date: "2026-12-10", count: 0 }],
  }}));
  await page.route("**/api/v1/context", (route) => route.fulfill({ json: {
    anonymous_session_id: null, csrf_token: null, saved_run_ids: [], anonymous_run_id: null,
    account: {
      user_id: userId, username: null, csrf_token: "test", current_run_id: null,
      expires_at: "2030-01-01T00:00:00Z",
    },
  }}));
  await page.goto("/account");
}

async function start(page: Page) {
  await page.getByRole("button", { name: /Карточки для заучивания/ }).click();
  await expect(page.getByRole("list", { name: "Темы" }).getByRole("button")).toHaveCount(5);
  await page.getByRole("button", { name: /Основы кода/ }).click();
}

const flip = (page: Page) => page.getByRole("button", { name: /Перевернуть/ });
const grade = (page: Page, known: boolean) =>
  page.getByRole("button", { name: known ? "Знаю" : "Ещё учу", exact: true });

test("study a full topic, retry just the difficult words, then restart", async ({ page }) => {
  const onboarding: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/v1/onboarding")) onboarding.push(request.url());
  });
  await signedIn(page);
  await start(page);
  await expect(flip(page)).toContainText("variable");
  await expect(grade(page, true)).toBeDisabled();
  await flip(page).press("Space");
  await expect(flip(page)).toContainText("переменная");
  await flip(page).click();
  await expect(flip(page)).toContainText("variable");
  for (let i = 0; i < 20; i++) {
    await flip(page).click();
    await grade(page, i > 1).click();
  }
  await expect(page.getByText("Знаю 18 из 20")).toBeVisible();
  await page.getByRole("button", { name: /Повторить сложные/ }).click();
  for (const word of ["variable", "function"]) {
    await expect(flip(page)).toContainText(word);
    await flip(page).click();
    await grade(page, true).click();
  }
  await expect(page.getByText("Знаю 20 из 20")).toBeVisible();
  await expect(page.getByRole("button", { name: /Повторить сложные/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Пройти заново" }).click();
  await expect(page.getByText("1 из 20", { exact: true })).toBeVisible();
  expect(onboarding).toEqual([]);
});

test("mobile topic, history, shuffle, reload and separate accounts", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await signedIn(page);
  await start(page);
  await flip(page).click();
  await grade(page, true).click();
  await page.getByRole("button", { name: "Перемешать" }).click();
  await expect(page.getByText("2 из 20", { exact: true })).toBeVisible();
  const word = await flip(page).innerText();
  await page.reload();
  await expect(flip(page)).toHaveText(word, { useInnerText: true });
  await expect(grade(page, true)).toBeDisabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.goBack();
  await expect(page.getByRole("button", { name: /Основы кода/ })).toContainText("1 из 20");
  await page.goForward();
  await expect(flip(page)).toHaveText(word, { useInnerText: true });
  await signedIn(page, "other");
  await start(page);
  await expect(page.getByText("1 из 20", { exact: true })).toBeVisible();
});

test("storage failure leaves a usable study round", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", { get() { throw new Error("blocked"); } });
  });
  await signedIn(page);
  await start(page);
  await flip(page).click();
  await grade(page, false).click();
  await expect(page.getByRole("status")).toContainText("Не удалось сохранить прогресс");
  await expect(page.getByText("2 из 20", { exact: true })).toBeVisible();
});

test("a guest cannot open a topic by URL", async ({ page }) => {
  await page.goto("/account?cards=code");
  await expect(page.getByRole("heading", { name: "Войти", exact: true })).toBeVisible();
  await expect(flip(page)).toHaveCount(0);
});

test("unknown topic opens the list and invalid saved words reset the round", async ({ page }) => {
  await signedIn(page);
  await page.evaluate(() => {
    localStorage.setItem("flashcards:v1:student:code", JSON.stringify({
      order: ["variable", "variable", "missing"], answers: [true],
    }));
  });
  await page.goto("/account?cards=missing");
  await page.getByRole("button", { name: /Основы кода/ }).click();
  await expect(page.getByText("1 из 20", { exact: true })).toBeVisible();
  await flip(page).click();
  await grade(page, false).click();
  await page.getByRole("button", { name: "К темам" }).click();
  await page.getByRole("button", { name: /Базы данных/ }).click();
  await expect(flip(page)).toContainText("database");
  await page.getByRole("button", { name: "К темам" }).click();
  await page.getByRole("button", { name: /Основы кода/ }).click();
  await expect(flip(page)).toContainText("function");
});

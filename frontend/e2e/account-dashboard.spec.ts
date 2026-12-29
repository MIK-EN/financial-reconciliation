import { expect, test } from "@playwright/test";
import { createAccount, ORIGIN as origin, uniqueName } from "./account-api-helper";

declare const process: { env: Record<string, string | undefined> };

test("account redirects guests to login and restores server trainer progress", async ({
  page,
  browser,
}) => {
  const username = uniqueName("dash");
  await createAccount(page.request, username);
  await page.goto("/account");
  await expect(
    page.getByRole("heading", { name: "Личный кабинет" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Активность", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Выйти" }).click();
  await page.goto("/account");
  await expect(
    page.getByRole("heading", { name: "Войти", exact: true }),
  ).toBeVisible();
  await page.getByLabel("Логин").fill(username);
  await page.getByLabel("Пароль").fill("correct horse 123");
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await expect(page).toHaveURL(/\/account$/);
  await expect(
    page.getByRole("heading", { name: "Активность", exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Личный кабинет" }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Активность", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Сложность чтения" })).toHaveCount(0);
  await expect(page.getByText(/подбор/i)).toHaveCount(0);

  await page.getByRole("link", { name: "Открыть тренажёр" }).click();
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.getByRole("link", { name: "Кабинет" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Выйти" })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole("button", { name: /Code review/ }).click();
  const trainer = await (await page.request.get("/api/v1/trainer")).json();
  const exercise = trainer.content.topics[0].exercises[0];
  const correctIndex = exercise.options.findIndex(
    (option: { id: string }) => option.id === exercise.correct_option_id,
  );
  await page.getByRole("radio").nth(correctIndex).check();
  let first = true;
  await page.route("**/api/v1/account/trainer/answers", async (route) => {
    if (first) {
      first = false;
      await route.fetch(); // Commit succeeded but its response was lost.
      await route.abort();
    } else await route.continue();
  });
  await page.getByRole("button", { name: "Проверить ответ" }).click();
  await expect(page.getByRole("alert")).toContainText("Не удалось сохранить");
  await page.getByRole("button", { name: "Проверить ответ" }).click();
  await expect(
    page.getByRole("button", { name: /Следующее задание/ }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Кабинет" }).click();
  await expect(page.getByText(/решено · 1 правильно/)).toBeVisible();
  const activity = page.getByLabel("Активность по дням");
  await expect(activity.getByRole("button")).toHaveCount(182);
  await activity.getByRole("button").last().focus();
  await expect(page.locator(".account-tooltip")).toContainText("действий");
  await page.getByRole("heading", { name: "Личный кабинет" }).click();
  if (process.env.CAPTURE_ACCOUNT_SCREENSHOTS) {
    await page.screenshot({
      path: "../docs/screenshots/account-desktop.png",
      fullPage: true,
    });
  }
  await page.setViewportSize({ width: 375, height: 812 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
  await expect(
    activity.getByRole("button", { includeHidden: false }),
  ).toHaveCount(84);
  if (process.env.CAPTURE_ACCOUNT_SCREENSHOTS) {
    await page.screenshot({
      path: "../docs/screenshots/account-mobile.png",
      fullPage: true,
    });
  }
  const cookies = await page.context().cookies();
  const other = await browser.newContext();
  await other.addCookies(cookies);
  const secondPage = await other.newPage();
  await secondPage.goto(`${origin}/trainer`);
  await expect(
    secondPage.getByRole("button", { name: /Code review/ }),
  ).toContainText("Пройдено 1/3");
  await other.close();
});

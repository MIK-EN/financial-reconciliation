import { expect, test } from "@playwright/test";

declare const process: { env: Record<string, string | undefined> };

test("account redirects guests to login and restores server trainer progress", async ({
  page,
  browser,
}) => {
  const username = `e2e_${Date.now()}_dashboard`;
  const origin = `http://127.0.0.1:${process.env.E2E_FRONTEND_PORT ?? "5173"}`;
  const session = await page.request.post("/api/v1/browser-session", {
    headers: { Origin: origin },
    data: {},
  });
  const headers = {
    Origin: origin,
    "X-CSRF-Token": (await session.json()).csrf_token,
  };
  let run = await (
    await page.request.post("/api/v1/onboarding", { headers, data: {} })
  ).json();
  while (run.status === "active") {
    run = await (
      await page.request.post(`/api/v1/onboarding/${run.id}/answers`, {
        headers,
        data: {
          step_id: run.step.id,
          mode: "all_known",
          word_ids: [],
          content_version: run.bundle_version,
        },
      })
    ).json();
  }
  const registered = await page.request.post("/api/v1/auth/register", {
    headers,
    data: { username, password: "correct horse 123", run_id: run.id },
  });
  expect(registered.status()).toBe(201);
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

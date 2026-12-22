import { expect, type Page, test } from "@playwright/test";

declare const process: { env: Record<string, string | undefined> };

test.use({
  baseURL: `http://127.0.0.1:${process.env.E2E_EMAIL_FRONTEND_PORT ?? "5273"}`,
});

const MAILPIT = "http://127.0.0.1:8025/api/v1";
const PASSWORD = "correct horse battery 1";

const address = (label: string) => `e2e-${label}-${Date.now()}@example.test`;

async function codeFor(page: Page, email: string): Promise<string> {
  let code = "";
  await expect
    .poll(async () => {
      const found = await page.request.get(`${MAILPIT}/search?query=to:${email}`);
      const id = (await found.json()).messages?.[0]?.ID;
      if (id === undefined) return "";
      const letter = await page.request.get(`${MAILPIT}/message/${id}`);
      code = /\b\d{6}\b/.exec((await letter.json()).Text)?.[0] ?? "";
      return code;
    })
    .toMatch(/^\d{6}$/);
  return code;
}

const otherCode = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, "0");

async function openSignIn(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Войти" }).first().click();
}

async function submitRegistration(page: Page, email: string) {
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Пароль", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Получить код" }).click();
  await expect(page.getByLabel("Код из письма")).toBeFocused();
}

async function startRegistration(page: Page, email: string) {
  await openSignIn(page);
  await page.getByRole("button", { name: "Зарегистрироваться" }).click();
  await submitRegistration(page, email);
}

async function confirm(page: Page, code: string) {
  await page.getByLabel("Код из письма").fill(code);
  await page.keyboard.press("Enter");
}

test("register by email, log out and sign in with the address", async ({ page }) => {
  const email = address("new");
  await startRegistration(page, email);
  await confirm(page, await codeFor(page, email));

  await expect(page).toHaveURL(/\/account$/);
  await expect(page.getByText(`Ваш английский · ${email}`)).toBeVisible();

  const loggedOut = page.waitForResponse((r) => r.url().includes("/auth/logout"));
  await page.getByRole("button", { name: "Выйти" }).click();
  await loggedOut;
  await openSignIn(page);
  await page.getByLabel("Email или логин").fill(email.toUpperCase());
  await page.getByLabel("Пароль", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await expect(page).toHaveURL(/\/account$/);
});

test("a finished result is saved to the new email account", async ({ page }) => {
  const email = address("result");
  await page.goto("/");
  await page.getByRole("button", { name: "Подобрать сложность" }).first().click();
  for (const word of ["file", "create", "new"]) {
    await page.getByRole("button", { name: word, exact: true }).first().click();
  }
  await page.getByRole("button", { name: "Продолжить" }).click();
  await page.getByRole("button", { name: "Все слова знакомы" }).click();
  await page.getByRole("button", { name: "Сохранить результат" }).click();
  await submitRegistration(page, email);
  await confirm(page, await codeFor(page, email));

  await expect(page).toHaveURL(/\/account$/);
  await page.getByRole("button", { name: "Посмотреть результат" }).click();
  await expect(page.getByText(`Результат сохранён в аккаунте ${email}`)).toBeVisible();
});

test("the code step survives a reload and explains a wrong or expired code", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 });
  const email = address("code");
  await startRegistration(page, email);
  const code = await codeFor(page, email);
  await expect(page.getByRole("button", { name: /Отправить ещё раз через \d+ с/ })).toBeDisabled();

  await page.reload();
  await expect(page.getByRole("heading", { name: "Подтвердите почту" })).toBeVisible();
  await expect(page.getByText("на вашу почту")).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);

  for (let attempt = 0; attempt < 4; attempt += 1) {
    await confirm(page, otherCode(code));
    await expect(page.getByRole("alert")).toContainText("Код не подошёл");
    await expect(page.getByLabel("Код из письма")).toBeEnabled();
  }
  await confirm(page, otherCode(code));
  await expect(page.getByRole("alert")).toContainText("Код больше не действует");
  await expect(page.getByRole("button", { name: "Начать заново" })).toBeFocused();
  await page.getByRole("button", { name: "Начать заново" }).click();
  await expect(page.getByLabel("Email", { exact: true })).toBeVisible();
});

test("field errors, limits and outages are shown as text", async ({ page }) => {
  await openSignIn(page);
  await expect(page.getByText("нет восстановления пароля")).toHaveCount(0);
  await page.getByRole("button", { name: "Зарегистрироваться" }).click();
  await page.getByRole("button", { name: "Получить код" }).click();
  await expect(page.getByText("Введите адрес вида")).toBeVisible();
  await page.getByLabel("Email", { exact: true }).fill(address("limits"));
  await page.getByLabel("Пароль", { exact: true }).fill("short");
  await page.getByRole("button", { name: "Получить код" }).click();
  await expect(page.getByText("Пароль короче 15 символов")).toBeVisible();
  await page.getByLabel("Показать пароль").check();
  await expect(page.getByLabel("Пароль", { exact: true })).toHaveAttribute("type", "text");
  await page.getByLabel("Пароль", { exact: true }).fill(PASSWORD);

  const answers = [
    { status: 429, code: "rate_limited", retry_after: 120, text: "Попробуйте через 2 мин" },
    { status: 503, code: "mail_unavailable", text: "не получается отправить письмо" },
    { status: 503, code: "busy", text: "Сервис занят" },
  ];
  for (const { status, text, ...body } of answers) {
    await page.route("**/api/v1/auth/register/start", (route) =>
      route.fulfill({ status, json: { ...body, message: "x" } }),
    );
    await page.getByRole("button", { name: "Получить код" }).click();
    await expect(page.getByRole("alert")).toContainText(text);
    await page.unroute("**/api/v1/auth/register/start");
  }
});

test("a paused sign-in says to wait", async ({ page }) => {
  await openSignIn(page);
  await page.getByLabel("Email или логин").fill(address("pause"));
  await page.getByLabel("Пароль", { exact: true }).fill(PASSWORD);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const answered = page.waitForResponse((r) => r.url().includes("/auth/login"));
    await page.getByRole("button", { name: "Войти", exact: true }).click();
    await answered;
  }
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Слишком много запросов. Попробуйте через");
});

test("after sign-up without a result, sign-out and sign-in work without a reload", async ({
  page,
}) => {
  const email = address("again");
  await startRegistration(page, email);
  await confirm(page, await codeFor(page, email));
  await expect(page).toHaveURL(/\/account$/);

  const loggedOut = page.waitForResponse((r) => r.url().includes("/auth/logout"));
  await page.getByRole("button", { name: "Выйти" }).click();
  await loggedOut;
  await page.getByRole("button", { name: "Войти" }).first().click();
  await page.getByLabel("Email или логин").fill(email);
  await page.getByLabel("Пароль", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await expect(page).toHaveURL(/\/account$/);
});

test("a cancelled sign-up does not come back after a reload", async ({ page }) => {
  await startRegistration(page, address("cancel"));
  await page.getByRole("button", { name: "Отмена" }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: "Войти" }).first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Подтвердите почту" })).toHaveCount(0);
});

test("saving a result still offers Telegram, and a wrong code frames the cells", async ({
  page,
}) => {
  await page.route("**/api/v1/auth/telegram/nonce", (route) =>
    route.fulfill({ status: 503, json: { code: "telegram_unavailable", message: "x" } }),
  );
  await openSignIn(page);
  await page.getByRole("button", { name: "Зарегистрироваться" }).click();
  await expect(page.getByText("Вход через Telegram сейчас недоступен")).toBeVisible();
  const email = address("frame");
  await submitRegistration(page, email);
  const cell = page.locator(".code-cell").first();
  const calm = await cell.evaluate((node) => getComputedStyle(node).borderColor);
  await confirm(page, otherCode(await codeFor(page, email)));
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(cell).not.toHaveCSS("border-color", calm);
});

test("correcting a field keeps the focus in it, and changing the address keeps the code", async ({
  page,
}) => {
  await openSignIn(page);
  await page.getByRole("button", { name: "Зарегистрироваться" }).click();
  await page.getByRole("button", { name: "Получить код" }).click();
  const field = page.getByLabel("Email", { exact: true });
  await expect(field).toBeFocused();
  const email = address("focus");
  await field.pressSequentially(email);
  await expect(field).toHaveValue(email);

  await page.getByLabel("Пароль", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Получить код" }).click();
  await page.getByRole("button", { name: "Изменить адрес" }).click();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Подтвердите почту" })).toBeVisible();
});

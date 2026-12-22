import { type Browser, expect, type Page, test } from "@playwright/test";

declare const process: { env: Record<string, string | undefined> };

const EMAIL_APP = `http://127.0.0.1:${process.env.E2E_EMAIL_FRONTEND_PORT ?? "5273"}`;
const OLD_APP = `http://127.0.0.1:${process.env.E2E_FRONTEND_PORT ?? "5173"}`;
const MAILPIT = "http://127.0.0.1:8025/api/v1";
const PASSWORD = "correct horse battery 1";
const NEW_PASSWORD = "brand new horse battery 2";

test.use({ baseURL: EMAIL_APP });

const address = (label: string) => `e2e-${label}-${Date.now()}@example.test`;

/** The newest letter to `email` that matches `pattern`; returns its first group. */
async function fromLetter(page: Page, email: string, pattern: RegExp): Promise<string> {
  let found = "";
  await expect
    .poll(async () => {
      const search = await page.request.get(`${MAILPIT}/search?query=to:${email}`);
      for (const { ID } of (await search.json()).messages ?? []) {
        const letter = await page.request.get(`${MAILPIT}/message/${ID}`);
        found = pattern.exec((await letter.json()).Text)?.[1] ?? "";
        if (found !== "") break;
      }
      return found;
    })
    .not.toBe("");
  return found;
}

const code = (page: Page, email: string) => fromLetter(page, email, /\b(\d{6})\b/);
const resetLink = (page: Page, email: string) =>
  fromLetter(page, email, /(http\S+\/reset-password#\S+)/);

async function openSignIn(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Войти" }).first().click();
}

async function signIn(page: Page, name: string, password: string) {
  await page.getByLabel("Email или логин").fill(name);
  await page.getByLabel("Пароль", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Войти", exact: true }).click();
}

async function register(page: Page, email: string) {
  await openSignIn(page);
  await page.getByRole("button", { name: "Зарегистрироваться" }).click();
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Пароль", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Получить код" }).click();
  await page.getByLabel("Код из письма").fill(await code(page, email));
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/account$/);
}

async function signOut(page: Page) {
  const done = page.waitForResponse((r) => r.url().includes("/auth/logout"));
  await page.getByRole("button", { name: "Выйти" }).click();
  await done;
}

async function requestLink(page: Page, email: string): Promise<string> {
  await openSignIn(page);
  await page.getByRole("button", { name: "Забыли пароль?" }).click();
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByRole("button", { name: "Получить ссылку" }).click();
  await expect(page.getByRole("status")).toContainText("Если такой адрес зарегистрирован");
  return resetLink(page, email);
}

async function setNewPassword(page: Page) {
  await page.getByLabel("Пароль", { exact: true }).fill(NEW_PASSWORD);
  await page.getByRole("button", { name: "Сохранить пароль" }).click();
  await expect(page.getByRole("status")).toContainText("Пароль изменён");
}

test("register, sign out, forget the password and sign in with a new one", async ({
  page,
  browser,
}) => {
  const email = address("reset");
  await register(page, email);
  await signOut(page);
  const link = await requestLink(page, email);
  const token = link.split("#")[1] as string;

  const clean = await browser.newPage();
  const leaks: string[] = [];
  clean.on("request", (request) => {
    const body = request.postData() ?? "";
    const headers = JSON.stringify(request.headers());
    const reset = request.url().endsWith("/api/v1/auth/password/reset");
    if (request.url().includes(token) || headers.includes(token)) leaks.push(request.url());
    if (body.includes(token) && !reset) leaks.push(request.url());
    if (request.url().includes("telegram.org")) leaks.push(request.url());
  });
  await clean.goto(link);
  await expect(clean).toHaveURL(`${EMAIL_APP}/reset-password`);
  await setNewPassword(clean);
  expect(leaks).toEqual([]);

  await clean.getByRole("link", { name: "Войти" }).click();
  await signIn(clean, email, PASSWORD);
  await expect(clean.getByRole("alert")).toBeVisible();
  await signIn(clean, email, NEW_PASSWORD);
  await expect(clean.getByText(`Ваш английский · ${email}`)).toBeVisible();
  await clean.close();
});

test("the link works beside another signed-in account and is gone after a reload", async ({
  page,
  browser,
}) => {
  const owner = address("owner");
  const other = address("other");
  await register(page, owner);
  await signOut(page);
  const link = await requestLink(page, owner);

  const second = await browser.newPage();
  await register(second, other);
  await second.goto(link);
  await second.reload();
  await expect(second.getByRole("alert")).toContainText("Откройте ссылку из письма ещё раз");

  await second.goto("about:blank");
  await second.goto(link);
  await setNewPassword(second);
  await expect(second.getByText(`Здесь открыт аккаунт ${other}`)).toBeVisible();

  await second.goto("about:blank");
  await second.goto(link);
  await second.getByLabel("Пароль", { exact: true }).fill(NEW_PASSWORD);
  await second.getByRole("button", { name: "Сохранить пароль" }).click();
  await expect(second.getByRole("alert")).toContainText("Ссылка больше не действует");
  await second.close();
});

/** Username accounts are made where the old sign-up is still open (flag off). */
async function oldAccount(browser: Browser, username: string) {
  const context = await browser.newContext({ baseURL: OLD_APP });
  const headers: Record<string, string> = { Origin: OLD_APP };
  const session = await context.request.post("/api/v1/browser-session", { headers, data: {} });
  headers["X-CSRF-Token"] = (await session.json()).csrf_token;
  let run = await (await context.request.post("/api/v1/onboarding", { headers, data: {} })).json();
  while (run.status === "active") {
    const data = {
      step_id: run.step.id,
      mode: "all_known",
      word_ids: [],
      content_version: run.bundle_version,
    };
    run = await (
      await context.request.post(`/api/v1/onboarding/${run.id}/answers`, { headers, data })
    ).json();
  }
  const created = await context.request.post("/api/v1/auth/register", {
    headers,
    data: { username, password: PASSWORD, run_id: run.id },
  });
  expect(created.status()).toBe(201);
  await context.close();
}

test("a username account adds an email in the cabinet", async ({ page, browser }) => {
  const username = `e2e_${Date.now()}_add`;
  const email = address("add");
  await oldAccount(browser, username);
  await openSignIn(page);
  await signIn(page, username, PASSWORD);

  // An address left unconfirmed must not greet the next account of this tab.
  await page.getByRole("button", { name: "Добавить почту" }).click();
  await page.getByLabel("Email", { exact: true }).fill(address("left"));
  await page.getByRole("button", { name: "Получить код" }).click();
  await expect(page.getByLabel("Код из письма")).toBeVisible();
  await signOut(page);
  const second = `${username}2`;
  await oldAccount(browser, second);
  await openSignIn(page);
  await signIn(page, second, PASSWORD);
  await expect(page.getByRole("button", { name: "Добавить почту" })).toBeVisible();
  await expect(page.getByLabel("Код из письма")).toHaveCount(0);

  await page.getByRole("button", { name: "Добавить почту" }).click();
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByRole("button", { name: "Получить код" }).click();
  await expect(page.getByLabel("Код из письма")).toBeFocused();
  // The same address again within the cooldown, and a reload: the code stays reachable.
  await page.getByRole("button", { name: "Изменить адрес" }).click();
  await page.getByRole("button", { name: "Получить код" }).click();
  await expect(page.getByLabel("Код из письма")).toBeFocused();
  await page.reload();
  await page.getByLabel("Код из письма").fill(await code(page, email));
  await page.getByRole("button", { name: "Подтвердить" }).click();

  await expect(page.getByRole("heading", { name: "Добавьте почту" })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Личный кабинет" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Добавьте почту" })).toHaveCount(0);
});

test("an unfinished sign-up does not take the place of the sign-in after a reset", async ({
  page,
}) => {
  const email = address("stale");
  await register(page, email);
  await signOut(page);
  // The address is taken, so this code can never match; the screen hints at a reset.
  await openSignIn(page);
  await page.getByRole("button", { name: "Зарегистрироваться" }).click();
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Пароль", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Получить код" }).click();
  await page.getByRole("button", { name: "Отмена" }).click();

  const link = await requestLink(page, email);
  await page.getByRole("button", { name: "Вернуться ко входу" }).click();
  await expect(page.getByLabel("Email или логин")).toBeFocused();
  const other = await page.context().newPage();
  await other.goto(link);
  await setNewPassword(other);
  await other.getByRole("link", { name: "Войти" }).click();
  await expect(other.getByLabel("Email или логин")).toBeVisible();
  await other.close();
});

test("a damaged link says so instead of blaming the password", async ({ page }) => {
  await page.goto(`${EMAIL_APP}/reset-password#abc.`);
  await expect(page.getByRole("alert")).toContainText("Ссылка больше не действует");
});

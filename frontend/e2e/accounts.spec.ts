import { expect, type Page, test } from "@playwright/test";
import { createAccount, PASSWORD, uniqueName } from "./account-api-helper";

const cabinet = (page: Page) => page.getByRole("heading", { name: "Личный кабинет" });
const loginHeading = (page: Page) => page.getByRole("heading", { name: "Войти", exact: true });

async function signIn(page: Page, username: string) {
  await page.getByLabel("Логин").fill(username);
  await page.getByLabel("Пароль").fill(PASSWORD);
  await page.getByRole("button", { name: "Войти", exact: true }).click();
}

async function logout(page: Page) {
  const loggedOut = page.waitForResponse(
    (response) =>
      response.url().includes("/api/v1/auth/logout") && response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Выйти" }).click();
  await loggedOut;
}

/** A signed-out browser that owns an account, on the sign-in form of /account. */
async function openAccountSignIn(page: Page, label: string): Promise<string> {
  const username = uniqueName(label);
  await createAccount(page.request, username);
  await page.context().clearCookies();
  await page.goto("/account");
  await expect(loginHeading(page)).toBeVisible();
  return username;
}

test("sign in, log out and sign in again opens the cabinet", async ({ page }) => {
  const username = await openAccountSignIn(page, "relogin");
  await signIn(page, username);
  await expect(cabinet(page)).toBeVisible();

  await logout(page);
  await page.getByRole("button", { name: "Войти" }).first().click();
  await signIn(page, username);
  await expect(page).toHaveURL(/\/account$/);
  await expect(cabinet(page)).toBeVisible();
});

test("a lost auth cookie sends the reload back to the sign-in", async ({ context, page }) => {
  const username = await openAccountSignIn(page, "lost");
  await signIn(page, username);
  await expect(cabinet(page)).toBeVisible();

  await context.clearCookies({ name: "eds_auth_dev" });
  await page.reload();
  await expect(loginHeading(page)).toBeVisible();
  await signIn(page, username);
  await expect(cabinet(page)).toBeVisible();
});

test("lost Set-Cookie on sign-in does not keep the user signed in", async ({ page }) => {
  const username = await openAccountSignIn(page, "cookie");
  await page.route("**/api/v1/auth/login", async (route) => {
    const response = await route.fetch();
    // route.fetch() shares the browser context's cookie jar, so the auth
    // cookie is stored before headers can be stripped; drop it explicitly.
    await page.context().clearCookies({ name: "eds_auth_dev" });
    const headers = { ...response.headers() };
    delete headers["set-cookie"];
    await route.fulfill({ response, headers });
  });

  await signIn(page, username);
  // The protected dashboard detects the lost auth cookie and opens the sign-in again.
  await expect(loginHeading(page)).toBeVisible();
  await page.reload();
  await expect(loginHeading(page)).toBeVisible();
});

test("a failed first load leaves no alert in the cabinet after signing in", async ({ page }) => {
  const username = uniqueName("stale_error");
  await createAccount(page.request, username);
  await page.context().clearCookies();
  // Not `times: 1`: the dev build loads the context twice.
  await page.route("**/api/v1/context", (route) => route.fulfill({ status: 503, json: {} }));
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("временно недоступен");
  await page.unroute("**/api/v1/context");

  await page.getByRole("banner").getByRole("button", { name: /Войти/ }).click();
  await signIn(page, username);

  await expect(cabinet(page)).toBeVisible();
  await expect(page.getByText("Сервис временно недоступен")).toHaveCount(0);
});

test("signing in works when session storage is blocked", async ({ page }) => {
  const username = uniqueName("no_storage");
  await createAccount(page.request, username);
  await page.context().clearCookies();
  await page.addInitScript(() => {
    Object.defineProperty(window, "sessionStorage", {
      get: () => {
        throw new DOMException("blocked", "SecurityError");
      },
    });
  });

  await page.goto("/account");
  await signIn(page, username);

  await expect(cabinet(page)).toBeVisible();
});

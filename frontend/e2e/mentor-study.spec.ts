import { expect, type Page, type PlaywrightWorkerArgs, test } from "@playwright/test";
import { createAccount, uniqueName } from "./account-api-helper";
import { grantTeacher, openAsTeacher, ORIGIN } from "./mentor-students-helper";

test.use({ baseURL: ORIGIN });

const CARDS = "**/api/v1/account/learning/cards";
const section = (page: Page) => page.getByRole("region", { name: "Карточки для заучивания" });
const opened = (page: Page, title: string) => page.getByRole("heading", { level: 1, name: title });
const GONE = "Этот набор карточек больше недоступен.";

/** A student signed in on the page; returns the code to give to a teacher. */
async function openAsStudent(page: Page): Promise<string> {
  await createAccount(page.request, uniqueName("pupil"), { origin: ORIGIN });
  return (await (await page.request.get("/api/v1/account/profile")).json()).student_code;
}

/** A teacher with one set of two cards assigned to the students, all through the API. */
async function prepareSet(playwright: PlaywrightWorkerArgs["playwright"], codes: string[], title: string) {
  const api = await playwright.request.newContext({ baseURL: ORIGIN });
  const username = uniqueName("teacher");
  await createAccount(api, username, { origin: ORIGIN });
  grantTeacher(username);
  const { account } = await (await api.get("/api/v1/context")).json();
  const headers = { Origin: ORIGIN, "X-CSRF-Token": account.csrf_token };
  const call = async (method: "post" | "put" | "patch", path: string, data: object) => {
    const response = await api[method](`/api/v1/account/teacher/${path}`, { headers, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const students: string[] = [];
  for (const code of codes) {
    students.push((await call("post", "students", { code, display_name: "Ученик" })).student_id);
  }
  const set = await call("post", "card-sets", { title });
  await call("post", `card-sets/${set.id}/cards`, { front: "apple", back: "яблоко" });
  const full = await call("post", `card-sets/${set.id}/cards`, { front: "pear", back: "груша" });
  const assign = (ids: string[]) => call("put", `card-sets/${set.id}/students`, { student_ids: ids });
  await assign(students);
  return {
    id: set.id as string,
    unassign: () => assign([]),
    edit: () => call("patch", `card-sets/${set.id}/cards/${full.cards[1].id}`, { back: "груша (плод)" }),
  };
}

async function learnOne(page: Page) {
  await page.getByRole("button", { name: /Перевернуть карточку/ }).click();
  await page.getByRole("button", { name: "Знаю" }).click();
}

test("a student studies an assigned set; progress survives a reload but not a new revision", async ({
  page,
  playwright,
}) => {
  await page.setViewportSize({ width: 375, height: 800 });
  const code = await openAsStudent(page);
  await page.goto("/account");
  await expect(section(page)).toContainText("Преподаватель пока не назначил карточки.");

  const title = "Ф".repeat(80);
  const set = await prepareSet(playwright, [code], title);
  await page.reload();
  await expect(page.getByRole("heading", { level: 2 })).toHaveText([
    "Занятия",
    "Карточки для заучивания",
    "Ваш код ученика",
  ]);
  await section(page).getByRole("button", { name: /Выучено 0 из 2/ }).click();

  await expect(page).toHaveURL(`${ORIGIN}/account?set=${set.id}`);
  await expect(opened(page, title)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Личный кабинет" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Ваш код ученика" })).toHaveCount(0);
  await learnOne(page);
  await page.reload();
  await expect(page.getByText("2 из 2")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);

  await page.goBack();
  await expect(section(page).getByRole("button", { name: /Выучено 1 из 2/ })).toBeVisible();
  await page.goForward();
  await expect(opened(page, title)).toBeVisible();

  await set.edit();
  await page.reload();
  await expect(page.getByText("1 из 2")).toBeVisible();
  await page.getByRole("button", { name: "В кабинет" }).click();
  await expect(page).toHaveURL(`${ORIGIN}/account`);
  await expect(section(page).getByRole("button", { name: /Выучено 0 из 2/ })).toBeVisible();
});

test("progress stays with its account, and an unassigned set says so", async ({ page, playwright }) => {
  const first = await openAsStudent(page);
  const cookies = await page.context().cookies();
  await page.context().clearCookies();
  const second = await openAsStudent(page);
  const set = await prepareSet(playwright, [first, second], "Фрукты");
  await page.goto(`/account?set=${set.id}`);
  await learnOne(page);
  await expect(page.getByText("2 из 2")).toBeVisible();

  await page.context().clearCookies();
  await page.context().addCookies(cookies);
  await page.reload();
  await expect(opened(page, "Фрукты")).toBeVisible();
  await expect(page.getByText("1 из 2")).toBeVisible();

  await set.unassign();
  await page.reload();
  await expect(page.getByText(GONE)).toBeVisible();
  await page.getByRole("button", { name: "В кабинет" }).click();
  await expect(section(page)).toContainText("Преподаватель пока не назначил карточки.");
});

/** Returns to the tab and waits until the sets are read again. */
async function comeBack(page: Page) {
  const read = page.waitForResponse(CARDS);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await (await read).finished();
}

test("an open set stays as it is until left, and a failed sign-out is still told", async ({ page, playwright }) => {
  const set = await prepareSet(playwright, [await openAsStudent(page)], "Фрукты");
  await page.goto("/account");
  await section(page).getByRole("button", { name: /Фрукты/ }).click();
  await learnOne(page);

  await set.edit();
  await comeBack(page);
  await expect(page.getByText("2 из 2")).toBeVisible();
  await page.getByRole("button", { name: "В кабинет" }).click();
  await section(page).getByRole("button", { name: /Выучено 0 из 2/ }).click();
  await learnOne(page);

  await set.unassign();
  await comeBack(page);
  await expect(page.getByText("2 из 2")).toBeVisible();
  await expect(page.getByText(GONE)).toHaveCount(0);

  await page.route("**/api/v1/auth/logout", (route) => route.abort());
  await page.getByRole("button", { name: "Выйти" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(opened(page, "Фрукты")).toBeVisible();

  await page.getByRole("button", { name: "В кабинет" }).click();
  await expect(section(page)).toContainText("Преподаватель пока не назначил карточки.");
  await page.goBack();
  await expect(page.getByText(GONE)).toBeVisible();
});

test("a failed load is repeated, and an ended session asks to sign in", async ({ page, playwright }) => {
  const set = await prepareSet(playwright, [await openAsStudent(page)], "Фрукты");
  const retry = page.getByRole("button", { name: "Повторить" });
  await page.route(CARDS, (route) => route.abort());
  await page.goto("/account?set=00000000-0000-0000-0000-000000000000");
  await expect(page.getByRole("alert")).toContainText("Не удалось загрузить карточки.");
  await expect(page.getByText(GONE)).toHaveCount(0);

  await page.unroute(CARDS);
  await retry.click();
  await expect(page.getByText(GONE)).toBeVisible();

  for (const [address, heading] of [
    ["/account", section(page).getByRole("heading")],
    [`/account?set=${set.id}`, opened(page, "Фрукты")],
  ] as const) {
    await page.route(CARDS, (route) => route.abort());
    await page.goto(address);
    await expect(page.getByRole("alert")).toContainText("Не удалось загрузить карточки.");
    await page.unroute(CARDS);
    await retry.click();
    await expect(heading).toBeFocused();
  }

  await page.route(CARDS, (route) =>
    route.fulfill({ status: 401, json: { code: "authentication_required", message: "x" } }),
  );
  await page.reload();
  await expect(page.getByRole("heading", { name: "Войти", exact: true })).toBeVisible();
});

test("a teacher has no study section, even by a set address", async ({ page }) => {
  let asked = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/api/v1/account/learning/cards")) asked += 1;
  });
  await openAsTeacher(page);
  await page.goto("/account?set=00000000-0000-0000-0000-000000000000");

  await expect(page.getByRole("heading", { name: "Ученики" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Личный кабинет" })).toBeVisible();
  await expect(section(page)).toHaveCount(0);
  await expect(page.getByText(GONE)).toHaveCount(0);
  expect(asked).toBe(0);
});

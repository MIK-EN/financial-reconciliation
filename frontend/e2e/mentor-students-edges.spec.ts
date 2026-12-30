import { expect, type Page, test } from "@playwright/test";
import { createAccount, uniqueName } from "./account-api-helper";
import {
  add,
  addButton,
  codeField,
  openAsTeacher,
  ORIGIN,
  PROFILE,
  status,
  studentCode,
  students,
  STUDENTS,
} from "./mentor-students-helper";

test.use({ baseURL: ORIGIN });

const ONE = `${STUDENTS}/*`;
const newName = (page: Page) => page.getByLabel("Новое имя");
const retryButton = (page: Page) => page.getByRole("button", { name: "Повторить" });
const heading = (page: Page, name: string) => page.getByRole("heading", { name });

/** Holds the calls of one method until released, with a stub answer or the server's own. */
async function hold(page: Page, url: string, method: string) {
  let release: (answer?: { status: number; json: object }) => void = () => {};
  const released = new Promise<{ status: number; json: object } | undefined>((done) => {
    release = done;
  });
  await page.route(url, async (route) => {
    if (route.request().method() !== method) return route.fallback();
    const answer = await released;
    await (answer ? route.fulfill(answer) : route.continue());
  });
  /** Answers and waits until the page has had the time to react. */
  return async (answer?: { status: number; json: object }) => {
    const response = page.waitForResponse((item) => item.request().method() === method);
    release(answer);
    await (await response).finished();
    await page.evaluate(() => new Promise((done) => setTimeout(done, 100)));
  };
}

const failure = (statusCode: number, code: string) => ({
  status: statusCode,
  json: { code, message: "x" },
});

async function teacherWithStudent(page: Page, code: string) {
  await openAsTeacher(page);
  await add(page, code, "Ира");
  await expect(students(page)).toHaveCount(1);
}

test("a lost answer to an added student is repaired by the next attempt", async ({ page, playwright }) => {
  const code = await studentCode(playwright);
  await openAsTeacher(page);
  await page.route(STUDENTS, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fetch();
    await route.abort();
  });
  await add(page, code, "Ира");
  await expect(page.getByRole("alert")).toContainText("Не удалось связаться с сервером.");
  await page.unroute(STUDENTS);
  await addButton(page).click();

  await expect(page.getByRole("alert")).toHaveText("Этот ученик уже в списке.");
  await expect(students(page)).toContainText(["Ира"]);
});

for (const [name, answer] of [
  ["a success", undefined],
  ["a failure", failure(503, "busy")],
] as const) {
  test(`${name} of adding leaves the focus where the teacher is typing`, async ({ page, playwright }) => {
    const code = await studentCode(playwright);
    const second = await studentCode(playwright);
    await teacherWithStudent(page, code);
    const release = await hold(page, STUDENTS, "POST");
    await add(page, second, "Олег");
    await page.getByRole("button", { name: "Переименовать Ира" }).click();
    await expect(newName(page)).toBeFocused();
    await release(answer);

    await expect(addButton(page)).toBeEnabled();
    await expect(newName(page)).toBeFocused();
  });
}

for (const [name, method, answer] of [
  ["a rename", "PATCH", undefined],
  ["a failed rename", "PATCH", failure(503, "busy")],
  ["a removal", "DELETE", undefined],
  ["a failed removal", "DELETE", failure(503, "busy")],
] as const) {
  test(`the end of ${name} leaves the focus in the other form`, async ({ page, playwright }) => {
    const code = await studentCode(playwright);
    await teacherWithStudent(page, code);
    const release = await hold(page, ONE, method);
    if (method === "PATCH") {
      await page.getByRole("button", { name: "Переименовать Ира" }).click();
      await newName(page).fill("Инна");
      await page.getByRole("button", { name: "Сохранить" }).click();
    } else {
      await page.getByRole("button", { name: "Убрать Ира" }).click();
      await page.getByRole("button", { name: "Да, убрать" }).click();
    }
    await codeField(page).focus();
    await release(answer);

    await expect(codeField(page)).toBeFocused();
  });
}

for (const [method, act] of [
  ["POST", (page: Page) => add(page, "ZZZZZZZZ", "Олег")],
  [
    "PATCH",
    async (page: Page) => {
      await page.getByRole("button", { name: "Переименовать Ира" }).click();
      await page.getByRole("button", { name: "Сохранить" }).click();
    },
  ],
] as const) {
  test(`a late 401 of ${method} after signing out does not open the sign-in form`, async ({ page, playwright }) => {
    const code = await studentCode(playwright);
    await teacherWithStudent(page, code);
    const release = await hold(page, method === "POST" ? STUDENTS : ONE, method);
    await act(page);
    await page.getByRole("button", { name: "Выйти" }).click();
    await expect(page.locator("h1#hero-title")).toBeVisible();
    await release(failure(401, "authentication_required"));

    await expect(page.locator("h1#hero-title")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Войти", exact: true })).toHaveCount(0);
  });
}

test("a changed sign-in asks to reload the page", async ({ page, playwright }) => {
  const code = await studentCode(playwright);
  await teacherWithStudent(page, code);
  const stale = failure(403, "csrf_not_allowed");
  await page.route(STUDENTS, (route) => route.fulfill(stale));
  await add(page, code, "Олег");
  await expect(page.getByRole("alert")).toContainText("Обновите страницу");

  await page.route(ONE, (route) => route.fulfill(stale));
  await page.getByRole("button", { name: "Переименовать Ира" }).click();
  await page.getByRole("button", { name: "Сохранить" }).click();
  await expect(students(page).getByRole("alert")).toContainText("Обновите страницу");
});

test("an empty new name is marked and focused", async ({ page, playwright }) => {
  const code = await studentCode(playwright);
  await teacherWithStudent(page, code);
  await page.getByRole("button", { name: "Переименовать Ира" }).click();
  await newName(page).fill("  ");
  await page.getByRole("button", { name: "Сохранить" }).click();

  await expect(newName(page)).toBeFocused();
  await expect(newName(page)).toHaveAttribute("aria-invalid", "true");
  await expect(newName(page)).toHaveAccessibleDescription("Введите имя ученика.");
  await newName(page).fill("Инна");
  await expect(newName(page)).toHaveAttribute("aria-invalid", "false");
});

test("a revoked role is explained instead of the list", async ({ page }) => {
  await page.route(STUDENTS, (route) => route.fulfill(failure(403, "teacher_required")));
  await openAsTeacher(page);

  await expect(page.getByRole("alert")).toHaveText("Роль учителя отозвана. Обновите страницу.");
  await expect(retryButton(page)).toHaveCount(0);
});

for (const [url, what, title, done] of [
  [PROFILE, "кабинет", "Ваш код ученика", "Кабинет загружен."],
  [STUDENTS, "список учеников", "Ученики", "Список учеников загружен."],
] as const) {
  test(`a repeated load of ${what} keeps the focus and announces the outcome`, async ({ page }) => {
    await page.route(url, (route) => route.abort());
    if (url === STUDENTS) await openAsTeacher(page);
    else {
      await createAccount(page.request, uniqueName("pupil"), { origin: ORIGIN });
      await page.goto("/account");
    }
    const alert = page.getByRole("alert");
    await expect(alert).toContainText(`Не удалось загрузить ${what}.`);

    await retryButton(page).click();
    await expect(alert).toContainText(`Не удалось загрузить ${what}.`);
    await expect(retryButton(page)).toBeFocused();

    await page.unroute(url);
    const release = await hold(page, url, "GET");
    await retryButton(page).click();
    await expect(retryButton(page)).toBeFocused();
    await release();

    await expect(heading(page, title)).toBeFocused();
    await expect(status(page, done)).toHaveCount(1);
  });
}

test("a late list reading does not bring a removed student back", async ({ page, playwright }) => {
  const code = await studentCode(playwright);
  await teacherWithStudent(page, code);
  // The reading that follows «уже в списке» is answered late, with what it saw before the removal.
  let release = () => {};
  const released = new Promise<void>((done) => (release = done));
  let held = false;
  await page.route(STUDENTS, async (route) => {
    if (route.request().method() !== "GET" || held) return route.fallback();
    held = true;
    const response = await route.fetch();
    await released;
    await route.fulfill({ response });
  });
  await add(page, code, "Ира");
  await expect(page.getByRole("alert")).toHaveText("Этот ученик уже в списке.");
  await page.getByRole("button", { name: "Убрать Ира" }).click();
  await page.getByRole("button", { name: "Да, убрать" }).click();
  await expect(students(page)).toHaveCount(0);
  const again = page.waitForResponse((response) => response.url().endsWith("/teacher/students") && response.request().method() === "GET");
  release();
  await (await again).finished();
  await page.waitForTimeout(500);

  await expect(students(page)).toHaveCount(0);
});

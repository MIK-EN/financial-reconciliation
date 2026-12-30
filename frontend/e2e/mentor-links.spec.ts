import { expect, type Page, test } from "@playwright/test";
import { add, openAsTeacher, ORIGIN, status, studentCode, students } from "./mentor-students-helper";

test.use({ baseURL: ORIGIN });

const LINKS = "**/api/v1/account/teacher/links";
const boards = (page: Page) => page.getByRole("region", { name: "Доски" });
const calls = (page: Page) => page.getByRole("region", { name: "Ссылки на звонки" });
const rows = (page: Page, list = "Список досок") => page.getByRole("list", { name: list }).getByRole("listitem");
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function addBoard(page: Page, title: string, url: string) {
  await page.getByLabel("Название доски").fill(title);
  await page.getByLabel("Ссылка на доску").fill(url);
  await button(page, "Добавить доску").click();
}

async function addCall(page: Page, title: string) {
  await page.getByLabel("Название звонка").fill(title);
  await page.getByLabel("Ссылка на звонок").fill("https://zoom.example/j/1?pwd=x");
  await button(page, "Добавить ссылку").click();
  await expect(button(page, `Назначить ${title}`)).toBeVisible();
}

async function assign(page: Page, title: string, name: string) {
  await button(page, `Назначить ${title}`).click();
  await page.getByRole("checkbox", { name }).check();
  await button(page, "Сохранить").click();
  await expect(button(page, `Назначить ${title}`)).toBeFocused();
}

test("a teacher adds, changes, assigns and deletes a board", async ({ page, playwright }) => {
  const code = await studentCode(playwright);
  await openAsTeacher(page);
  await expect(page.getByText("Пока нет досок.")).toBeVisible();
  await expect(page.getByText("Пока нет ссылок на звонки.")).toBeVisible();
  await expect(page.getByText("Здесь появятся занятия")).toHaveCount(0);

  await addBoard(page, "Доска", "http://board.example");
  const url = page.getByLabel("Ссылка на доску");
  await expect(url).toBeFocused();
  await expect(url).toHaveAttribute("aria-invalid", "true");
  await expect(url).toHaveAccessibleDescription("Нужна ссылка, начинающаяся с https://.");

  await addBoard(page, "Доска", "  https://board.example/a  ");
  const link = rows(page).getByRole("link");
  await expect(link).toHaveAttribute("href", "https://board.example/a");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  await expect(page.getByLabel("Название доски")).toBeFocused();
  await expect(page.getByLabel("Название доски")).toHaveValue("");
  await expect(status(page, "Добавлено: «Доска».")).toHaveCount(1);

  await button(page, "Изменить Доска").click();
  const editing = rows(page).getByLabel("Название доски");
  await expect(editing).toBeFocused();
  await editing.fill("Грамматика");
  await button(page, "Сохранить").click();
  await expect(button(page, "Изменить Грамматика")).toBeFocused();

  // The list of students to choose from follows the section above.
  await button(page, "Назначить Грамматика").click();
  await expect(boards(page).getByText("Сначала добавьте учеников.")).toBeVisible();
  await add(page, code, "Ира");
  await expect(page.getByRole("checkbox", { name: "Ира" })).not.toBeChecked();
  await button(page, "Отмена").click();
  await assign(page, "Грамматика", "Ира");
  await expect(rows(page)).toContainText("Ученики: Ира");
  await page.reload();
  await expect(rows(page)).toContainText("Ученики: Ира");

  // A removed student who comes back is not assigned any more.
  await button(page, "Убрать Ира").click();
  await button(page, "Да, убрать").click();
  await expect(students(page)).toHaveCount(0);
  await add(page, code, "Ира");
  await expect(rows(page)).toContainText("Никому не назначено.");

  await button(page, "Удалить Грамматика").click();
  await expect(button(page, "Отмена")).toBeFocused();
  await button(page, "Да, удалить").click();
  await expect(rows(page)).toHaveCount(0);
  await expect(boards(page).getByRole("heading")).toBeFocused();
});

test("a student keeps one call link of a teacher", async ({ page, playwright }) => {
  const code = await studentCode(playwright);
  await openAsTeacher(page);
  await add(page, code, "Ира");
  await addCall(page, "Старая");
  await addCall(page, "Новая");
  await assign(page, "Старая", "Ира");
  await assign(page, "Новая", "Ира");

  const list = rows(page, "Список ссылок на звонки");
  await expect(list.filter({ hasText: "Новая" })).toContainText("Ученики: Ира");
  await expect(list.filter({ hasText: "Старая" })).toContainText("Никому не назначено.");
  await expect(calls(page).getByText("новая заменит прежнюю")).toBeVisible();
});

test("one request per submit, and its late end does not move the focus or sign out", async ({ page }) => {
  await openAsTeacher(page);
  let posts = 0;
  let release = () => {};
  await page.route(LINKS, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    posts += 1;
    await new Promise<void>((done) => (release = done));
    await route.fulfill({ status: 401, json: { code: "authentication_required", message: "x" } });
  });
  await addBoard(page, "Доска", "https://board.example");
  await page.getByLabel("Ссылка на доску").evaluate((input: HTMLInputElement) => input.form?.requestSubmit());
  await button(page, "Выйти").click();
  await expect(page.locator("h1#hero-title")).toBeVisible();
  const answered = page.waitForResponse((response) => response.request().method() === "POST");
  release();
  await (await answered).finished();
  await page.waitForTimeout(200);

  expect(posts).toBe(1);
  await expect(page.getByRole("heading", { name: "Войти", exact: true })).toHaveCount(0);
});

test("long titles and links fit a narrow screen", async ({ page, playwright }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  const code = await studentCode(playwright);
  await openAsTeacher(page);
  await add(page, code, "И".repeat(80));
  const title = "Д".repeat(80);
  await addBoard(page, title, `https://board.example/${"a".repeat(300)}`);
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  await expect(rows(page)).toHaveCount(1);
  expect(await overflow()).toBeLessThanOrEqual(0);
  await button(page, `Назначить ${title}`).click();
  await expect(page.getByRole("checkbox")).toBeVisible();
  expect(await overflow()).toBeLessThanOrEqual(0);
});

/** A board and two students on the screen of a teacher. */
async function prepare(page: Page, codes: string[]) {
  await openAsTeacher(page);
  for (const [index, code] of codes.entries()) await add(page, code, index === 0 ? "Ира" : "Олег");
  await addBoard(page, "Доска", "https://board.example/old");
  await expect(rows(page)).toHaveCount(1);
}

async function secondTab(page: Page) {
  const other = await page.context().newPage();
  await other.goto("/account");
  await expect(button(other, "Назначить Доска")).toBeEnabled();
  return other;
}

const box = (page: Page, name: string) => page.getByRole("checkbox", { name });

test("an assignment made in another tab survives saving here", async ({ page, playwright }) => {
  await prepare(page, [await studentCode(playwright), await studentCode(playwright)]);
  const other = await secondTab(page);
  await assign(other, "Доска", "Ира");

  // Opening the form reads the links again.
  await button(page, "Назначить Доска").click();
  await expect(box(page, "Ира")).toBeChecked();
  // Changes made while the form is open: the save puts only the edits on top.
  await button(other, "Назначить Доска").click();
  await box(other, "Ира").uncheck();
  await button(other, "Сохранить").click();
  await expect(status(other, "Назначения сняты: «Доска».")).toHaveCount(1);
  await expect(rows(other)).toContainText("Никому не назначено.");
  await box(page, "Олег").check();
  await button(page, "Сохранить").click();

  await expect(rows(page)).toContainText("Ученики: Олег");
  await expect(rows(page)).not.toContainText("Ира");
});

test("a saved title does not bring back an old url", async ({ page }) => {
  await prepare(page, []);
  const other = await secondTab(page);
  await button(page, "Изменить Доска").click();
  await button(other, "Изменить Доска").click();
  await rows(other).getByLabel("Ссылка на доску").fill("https://board.example/new");
  await button(other, "Сохранить").click();
  await expect(button(other, "Изменить Доска")).toBeFocused();
  await rows(page).getByLabel("Название доски").fill("Грамматика");
  await button(page, "Сохранить").click();

  await expect(rows(page).getByRole("link")).toHaveAttribute("href", "https://board.example/new");
});

test("the first student does not pull the focus into an open choice", async ({ page, playwright }) => {
  const code = await studentCode(playwright);
  await prepare(page, []);
  await button(page, "Назначить Доска").click();
  await expect(button(page, "Отмена")).toBeFocused();
  await add(page, code, "Ира");

  await expect(box(page, "Ира")).toBeVisible();
  await expect(page.getByLabel("Код ученика")).toBeFocused();
});

test("a lost answer to a new link shows the stored one", async ({ page }) => {
  await openAsTeacher(page);
  await page.route(LINKS, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fetch();
    await route.abort();
  });
  await addBoard(page, "Доска", "https://board.example");

  await expect(boards(page).getByRole("alert")).toContainText("Не удалось связаться с сервером.");
  await expect(rows(page)).toHaveCount(1);
});

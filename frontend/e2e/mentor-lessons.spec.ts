import { expect, type Page, type PlaywrightWorkerArgs, test } from "@playwright/test";
import { createAccount, uniqueName } from "./account-api-helper";
import { grantTeacher, openAsTeacher, ORIGIN, status } from "./mentor-students-helper";

test.use({ baseURL: ORIGIN });

const LEARNING = "**/api/v1/account/learning";
const lessons = (page: Page) => page.getByRole("region", { name: "Занятия" });
const teacher = (page: Page, name: string) => lessons(page).getByRole("region", { name });
const joinName = /^Подключиться к занятию/;

/** A student signed in on the page; returns the code to give to a teacher. */
async function openAsStudent(page: Page): Promise<string> {
  await createAccount(page.request, uniqueName("pupil"), { origin: ORIGIN });
  return (await (await page.request.get("/api/v1/account/profile")).json()).student_code;
}

/** A teacher who adds the student and assigns the links, all through the API. */
async function prepareTeacher(
  playwright: PlaywrightWorkerArgs["playwright"],
  code: string,
  { name, links = [] }: { name?: string; links?: { kind: "board" | "call"; title: string; url: string }[] },
) {
  const api = await playwright.request.newContext({ baseURL: ORIGIN });
  const username = uniqueName("teacher");
  await createAccount(api, username, { origin: ORIGIN });
  grantTeacher(username, name);
  const { account } = await (await api.get("/api/v1/context")).json();
  const headers = { Origin: ORIGIN, "X-CSRF-Token": account.csrf_token };
  const added = await api.post("/api/v1/account/teacher/students", {
    headers,
    data: { code, display_name: "Ученик" },
  });
  expect(added.status(), await added.text()).toBe(201);
  const { student_id } = await added.json();
  for (const data of links) {
    const created = await api.post("/api/v1/account/teacher/links", { headers, data });
    expect(created.status(), await created.text()).toBe(201);
    const assigned = await api.put(`/api/v1/account/teacher/links/${(await created.json()).id}/students`, {
      headers,
      data: { student_ids: [student_id] },
    });
    expect(assigned.ok(), await assigned.text()).toBe(true);
  }
  await api.dispose();
}

test("a student sees the call button and the boards of each teacher above the code", async ({
  page,
  playwright,
}) => {
  const code = await openAsStudent(page);
  await page.goto("/account");
  await expect(lessons(page)).toContainText("У вас пока нет преподавателя.");

  await prepareTeacher(playwright, code, {
    name: "Анна Петровна",
    links: [
      { kind: "call", title: "Звонок", url: "https://zoom.example/j/1?pwd=x" },
      { kind: "board", title: "Грамматика", url: "https://board.example/a" },
    ],
  });
  await prepareTeacher(playwright, code, {});
  await page.reload();

  const first = teacher(page, "Анна Петровна");
  const call = first.getByRole("link", { name: joinName });
  await expect(call).toHaveAttribute("href", "https://zoom.example/j/1?pwd=x");
  const board = first.getByRole("list", { name: "Доски" }).getByRole("link", { name: "Грамматика" });
  await expect(board).toHaveAttribute("href", "https://board.example/a");
  for (const link of [call, board]) {
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  }
  const second = teacher(page, "Ваш преподаватель");
  await expect(second).toContainText("Преподаватель пока ничего не назначил.");
  await expect(second.getByRole("link")).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 2 })).toHaveText([
    "Занятия",
    "Карточки для заучивания",
    "Ваш код ученика",
  ]);
});

test("a teacher has no lessons block", async ({ page }) => {
  let asked = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/api/v1/account/learning")) asked += 1;
  });
  await openAsTeacher(page);

  await expect(page.getByRole("heading", { name: "Доски" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Занятия" })).toHaveCount(0);
  expect(asked).toBe(0);
});

test("a failed load is repeated, and an ended session asks to sign in", async ({ page }) => {
  await openAsStudent(page);
  await page.route(LEARNING, (route) => route.abort());
  await page.goto("/account");
  await expect(page.getByRole("alert")).toContainText("Не удалось загрузить занятия.");
  // The code does not depend on the lessons.
  await expect(page.getByRole("heading", { name: "Ваш код ученика" })).toBeVisible();

  await page.unroute(LEARNING);
  await page.getByRole("button", { name: "Повторить" }).click();
  await expect(page.getByRole("heading", { name: "Занятия" })).toBeFocused();
  await expect(status(page, "Занятия загружены.")).toHaveCount(1);

  await page.route(LEARNING, (route) =>
    route.fulfill({ status: 401, json: { code: "authentication_required", message: "x" } }),
  );
  await page.reload();
  await expect(page.getByRole("heading", { name: "Войти", exact: true })).toBeVisible();
});

test("a tab left open reads the links again on return", async ({ page }) => {
  await openAsStudent(page);
  let url = "https://zoom.example/old";
  await page.route(LEARNING, (route) =>
    route.fulfill({
      json: { teachers: [{ teacher_name: "Анна", call: { id: "1", title: "Звонок", url }, boards: [] }] },
    }),
  );
  await page.goto("/account");
  const call = page.getByRole("link", { name: joinName });
  await expect(call).toHaveAttribute("href", url);

  url = "https://zoom.example/new";
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

  await expect(call).toHaveAttribute("href", url);
});

test("long names and titles fit a narrow screen", async ({ page, playwright }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  const code = await openAsStudent(page);
  await prepareTeacher(playwright, code, {
    name: "И".repeat(80),
    links: [
      { kind: "call", title: "Звонок", url: "https://zoom.example/j/1" },
      { kind: "board", title: "Д".repeat(80), url: `https://board.example/${"a".repeat(300)}` },
    ],
  });
  await page.goto("/account");

  await expect(page.getByRole("link", { name: joinName })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
});

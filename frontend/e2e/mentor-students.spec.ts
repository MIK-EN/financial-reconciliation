import { expect, test } from "@playwright/test";
import { createAccount, uniqueName } from "./account-api-helper";
import {
  add,
  addButton,
  codeField,
  nameField,
  openAsTeacher,
  ORIGIN,
  PROFILE,
  status,
  studentCode,
  students,
  STUDENTS,
} from "./mentor-students-helper";

test.use({ baseURL: ORIGIN });

test("a student sees the code and copies it", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await createAccount(page.request, uniqueName("pupil"), { origin: ORIGIN });
  const { student_code } = await (await page.request.get("/api/v1/account/profile")).json();
  await page.goto("/account");

  await expect(page.getByText(student_code, { exact: true })).toBeVisible();
  await expect(page.getByText("Отправьте этот код преподавателю")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Ученики" })).toHaveCount(0);
  await page.getByRole("button", { name: "Скопировать" }).click();

  await expect(status(page, "Код скопирован.")).toHaveCount(1);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(student_code);
});

test("a teacher adds, renames and removes a student", async ({ page, playwright }) => {
  const code = await studentCode(playwright);
  await openAsTeacher(page);
  await expect(page.getByText("Ваш код ученика")).toHaveCount(0);
  await expect(page.getByText("Пока нет учеников.")).toBeVisible();

  await add(page, ` ${code.toLowerCase()} `, "Аня");
  await expect(students(page)).toContainText(["Аня"]);
  await expect(codeField(page)).toBeFocused();
  await expect(codeField(page)).toHaveValue("");
  await expect(nameField(page)).toHaveValue("");

  await page.getByRole("button", { name: "Переименовать Аня" }).click();
  await expect(page.getByLabel("Новое имя")).toBeFocused();
  await page.getByLabel("Новое имя").fill("Анна");
  await page.getByRole("button", { name: "Сохранить" }).click();
  await expect(page.getByRole("button", { name: "Переименовать Анна" })).toBeFocused();
  await expect(status(page, "Имя изменено: «Анна».")).toHaveCount(1);
  await page.reload();
  await expect(students(page)).toContainText(["Анна"]);

  await page.getByRole("button", { name: "Убрать Анна" }).click();
  await expect(page.getByText("Убрать «Анна» из списка?")).toBeVisible();
  await page.getByRole("button", { name: "Отмена" }).click();
  await expect(page.getByRole("button", { name: "Убрать Анна" })).toBeFocused();
  await page.getByRole("button", { name: "Убрать Анна" }).click();
  await page.getByRole("button", { name: "Да, убрать" }).click();

  await expect(page.getByText("Пока нет учеников.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Ученики" })).toBeFocused();
  await page.reload();
  await expect(page.getByText("Пока нет учеников.")).toBeVisible();
});

test("the form explains what the server refused", async ({ page, playwright }) => {
  const code = await studentCode(playwright);
  await openAsTeacher(page);
  const { student_code: own } = await (await page.request.get("/api/v1/account/profile")).json();
  const alert = page.getByRole("alert");

  await addButton(page).click();
  await expect(alert).toHaveText("Введите код ученика.");
  await expect(codeField(page)).toBeFocused();
  await add(page, code, "   ");
  await expect(alert).toHaveText("Введите имя ученика.");
  await expect(nameField(page)).toBeFocused();

  await add(page, "ZZZZZZZZ", "Боря");
  await expect(alert).toHaveText("Ученик с таким кодом не найден. Проверьте код.");
  await expect(codeField(page)).toHaveAttribute("aria-invalid", "true");
  await expect(codeField(page)).toBeFocused();
  await add(page, own, "Боря");
  await expect(alert).toHaveText("Это ваш собственный код.");
  await add(page, code, "Боря");
  await expect(students(page)).toHaveCount(1);
  await add(page, code, "Боря ещё раз");
  await expect(alert).toHaveText("Этот ученик уже в списке.");
  await expect(students(page)).toHaveCount(1);

  for (const [status, body, text] of [
    [429, { code: "rate_limited", message: "x" }, "Слишком много попыток. Подождите минуту и повторите."],
    [409, { code: "students_limit_reached", message: "x" }, "Достигнут предел числа учеников."],
    [503, { code: "busy", message: "x" }, "Не удалось выполнить действие. Попробуйте ещё раз."],
  ] as const) {
    await page.route(STUDENTS, (route) => route.fulfill({ status, json: body }));
    await add(page, code, "Вера");
    await expect(alert).toHaveText(text);
    await page.unroute(STUDENTS);
  }
});

test("a student removed elsewhere leaves the list", async ({ page, playwright }) => {
  const code = await studentCode(playwright);
  await openAsTeacher(page);
  await add(page, code, "Гена");
  await expect(students(page)).toHaveCount(1);
  await page.route(`${STUDENTS}/*`, (route) =>
    route.fulfill({ status: 404, json: { code: "student_not_found", message: "x" } }),
  );
  await page.getByRole("button", { name: "Убрать Гена" }).click();
  await page.getByRole("button", { name: "Да, убрать" }).click();

  await expect(status(page, "Этого ученика уже нет в списке.")).toHaveCount(1);
  await expect(page.getByText("Пока нет учеников.")).toBeVisible();
});

test("the form cannot be sent twice", async ({ page, playwright }) => {
  const code = await studentCode(playwright);
  await openAsTeacher(page);
  let posts = 0;
  await page.route(STUDENTS, async (route) => {
    if (route.request().method() === "POST") {
      posts += 1;
      await new Promise((done) => setTimeout(done, 300));
    }
    await route.continue();
  });
  await codeField(page).fill(code);
  await nameField(page).fill("Даша");
  await page.locator("form", { has: codeField(page) }).evaluate((form: HTMLFormElement) => {
    form.requestSubmit();
    form.requestSubmit();
  });

  await expect(students(page)).toHaveCount(1);
  expect(posts).toBe(1);
});

test("an ended session asks to sign in", async ({ page }) => {
  const ended = { status: 401, json: { code: "authentication_required", message: "x" } };
  await openAsTeacher(page);
  await page.route(STUDENTS, (route) => route.fulfill(ended));
  await add(page, "ZZZZZZZZ", "Егор");
  await expect(page.getByRole("heading", { name: "Войти", exact: true })).toBeVisible();

  await page.route(PROFILE, (route) => route.fulfill(ended));
  await page.goto("/account");
  await expect(page.getByRole("heading", { name: "Войти", exact: true })).toBeVisible();
});

test("at 375 px long names do not scroll the page sideways", async ({ page, playwright }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const code = await studentCode(playwright);
  await openAsTeacher(page);
  await add(page, code, "Ж".repeat(80));
  await expect(students(page)).toHaveCount(1);
  const width = () => page.evaluate(() => document.documentElement.scrollWidth);
  expect(await width()).toBe(375);
  await page.getByRole("button", { name: /^Убрать Ж/ }).click();
  expect(await width()).toBe(375);
});

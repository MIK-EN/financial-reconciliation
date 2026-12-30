import { execSync } from "node:child_process";
import { expect, type Page, type PlaywrightWorkerArgs } from "@playwright/test";
import { createAccount, uniqueName } from "./account-api-helper";

declare const process: { env: Record<string, string | undefined> };

export const ORIGIN = `http://127.0.0.1:${process.env.E2E_MENTOR_FRONTEND_PORT ?? "5373"}`;
export const PROFILE = "**/api/v1/account/profile";
export const STUDENTS = "**/api/v1/account/teacher/students";

export const status = (page: Page, text: string) => page.getByRole("status").filter({ hasText: text });

/** The only way to get the role: the server command, on the test database alone. */
export function grantTeacher(username: string, name?: string) {
  execSync(
    "if [ -f ./.env ]; then set -a; . ./.env; set +a; fi; " +
      ': "${TEST_DATABASE_URL:?TEST_DATABASE_URL must point to a *_test database}"; ' +
      'case "$TEST_DATABASE_URL" in *_test) ;; ' +
      '*) echo "Refusing to run E2E: TEST_DATABASE_URL must end with _test" >&2; exit 1;; esac; ' +
      'DATABASE_URL="$TEST_DATABASE_URL" uv run --locked python -m english_for_developers.cli ' +
      'users teacher grant --username "$E2E_TEACHER"' +
      (name === undefined ? "" : ' --name "$E2E_TEACHER_NAME"'),
    { cwd: "..", env: { ...process.env, E2E_TEACHER: username, E2E_TEACHER_NAME: name }, stdio: "pipe" },
  );
}

/** Another account in its own cookie jar; returns the code the student would send. */
export async function studentCode(playwright: PlaywrightWorkerArgs["playwright"]): Promise<string> {
  const context = await playwright.request.newContext({ baseURL: ORIGIN });
  await createAccount(context, uniqueName("pupil"), { origin: ORIGIN });
  const profile = await (await context.get("/api/v1/account/profile")).json();
  await context.dispose();
  return profile.student_code;
}

export async function openAsTeacher(page: Page) {
  const username = uniqueName("teacher");
  await createAccount(page.request, username, { origin: ORIGIN });
  grantTeacher(username);
  await page.goto("/account");
  await expect(page.getByRole("heading", { name: "Ученики" })).toBeVisible();
}

export const codeField = (page: Page) => page.getByLabel("Код ученика");
export const nameField = (page: Page) => page.getByLabel("Имя ученика");
export const addButton = (page: Page) => page.getByRole("button", { name: "Добавить ученика" });
export const students = (page: Page) => page.getByRole("list", { name: "Список учеников" }).getByRole("listitem");

export async function add(page: Page, code: string, name: string) {
  await codeField(page).fill(code);
  await nameField(page).fill(name);
  await addButton(page).click();
}

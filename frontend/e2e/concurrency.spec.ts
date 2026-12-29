import { expect, type Page, test } from "@playwright/test";
import { createAccount, uniqueName } from "./account-api-helper";

const wordPopup = (page: Page) => page.getByRole("dialog", { name: /Перевод слова/ });

/** Reads the text and opens the popup of one word, ready to be saved. */
async function readAndOpen(page: Page) {
  await page.locator("label.import-mode", { hasText: "Текст" }).click();
  await page.getByLabel("Текст на английском").fill("Deploy notes\n\nWe deployed the service today.");
  await page.getByRole("button", { name: "Начать чтение" }).click();
  await page.locator("[lang='en'].reader-body").getByRole("button", { name: "deployed", exact: true }).click();
  await expect(wordPopup(page).getByRole("button", { name: "Сохранить", exact: true })).toBeVisible();
}

async function save(page: Page) {
  await wordPopup(page).getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(wordPopup(page).getByText("✓ Сохранено")).toBeVisible();
}

const bank = (page: Page) =>
  page.evaluate(async () => (await fetch("/api/v1/reader/words")).json()) as Promise<
    { review_count: number; due_at: string }[]
  >;

test("a rating from a stale tab does not overwrite the newer one", async ({ context, page }) => {
  await createAccount(page.request, uniqueName("two"));
  await page.goto("/");
  await readAndOpen(page);
  await save(page);

  const second = await context.newPage();
  for (const tab of [page, second]) {
    await tab.goto("/");
    await tab.getByRole("button", { name: "Повторить", exact: true }).click();
  }

  for (const tab of [page, second]) await tab.getByRole("button", { name: "Показать" }).click();
  await page.getByRole("group", { name: "Оценка" }).getByRole("button", { name: /^Легко/ }).click();
  await expect(page.getByText(/Повторено 1/)).toBeVisible();
  const [rated] = await bank(page);

  await second.getByRole("group", { name: "Оценка" }).getByRole("button", { name: /^Не вспомнил/ }).click();
  await expect(second.getByText("Эти слова уже повторены в другом окне")).toBeVisible();
  await expect(second.getByRole("alert")).toHaveCount(0);
  const [after] = await bank(page);
  expect(after).toEqual(rated);
  expect(after?.review_count).toBe(1);
});

test("the same word saved from two tabs stays one word", async ({ context, page }) => {
  await createAccount(page.request, uniqueName("dup"));
  const second = await context.newPage();
  await page.goto("/");
  await second.goto("/");

  // Both tabs see the word as new before either of them saves it.
  await readAndOpen(page);
  await readAndOpen(second);
  await save(page);
  await save(second);

  expect(await bank(page)).toHaveLength(1);
});

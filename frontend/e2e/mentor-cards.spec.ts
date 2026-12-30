import { expect, type Page, test } from "@playwright/test";
import { add, openAsTeacher, ORIGIN, status, studentCode } from "./mentor-students-helper";

test.use({ baseURL: ORIGIN });

const region = (page: Page) => page.getByRole("region", { name: "Карточки" });
const sets = (page: Page) => page.getByRole("list", { name: "Список блоков" }).locator(":scope > li");
const cards = (page: Page) => page.getByRole("list", { name: /^Карточки блока/ }).getByRole("listitem");
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const front = (page: Page) => page.getByLabel("Слово", { exact: true });
const back = (page: Page) => page.getByLabel("Перевод", { exact: true });

async function addSet(page: Page, title: string) {
  await page.getByLabel("Название блока").fill(title);
  await button(page, "Добавить блок").click();
  await expect(button(page, `Изменить ${title}`)).toBeVisible();
}

async function addCard(page: Page, word: string, translation: string) {
  await front(page).fill(word);
  await back(page).fill(translation);
  await back(page).press("Enter");
}

async function secondTab(page: Page) {
  const other = await page.context().newPage();
  await other.goto("/account");
  await expect(button(other, "Изменить Еда")).toBeVisible();
  return other;
}

test("a teacher builds a set card by card, changes and deletes it", async ({ page }) => {
  await openAsTeacher(page);
  await expect(page.getByText("Пока нет блоков.")).toBeVisible();
  await addSet(page, "Еда");
  await button(page, "Карточки Еда").click();
  await expect(page.getByText("Пока нет карточек.")).toBeVisible();

  await addCard(page, "apple", "яблоко");
  await expect(front(page)).toBeFocused();
  await expect(front(page)).toHaveValue("");
  await expect(back(page)).toHaveValue("");
  await addCard(page, "pear", "груша");
  await expect(cards(page)).toHaveCount(2);
  await expect(sets(page)).toContainText("Карточек: 2");

  await addCard(page, "Apple", "яблоко");
  await expect(region(page).getByRole("alert")).toHaveText("Такая карточка в этом блоке уже есть.");

  // A half-typed new card survives renaming the set and editing a card.
  await button(page, "Изменить pear").click();
  await front(page).first().fill("plum");
  await button(page, "Изменить Еда").click();
  await page.getByLabel("Название блока").first().fill("Фрукты");
  await button(page, "Сохранить").first().click();
  await expect(button(page, "Изменить Фрукты")).toBeFocused();
  await expect(front(page).last()).toHaveValue("Apple");
  await button(page, "Сохранить").click();
  await expect(button(page, "Изменить plum")).toBeFocused();
  await expect(cards(page).last()).toContainText("груша");

  await button(page, "Удалить plum").click();
  await button(page, "Да, удалить").click();
  await expect(cards(page)).toHaveCount(1);
  await expect(page.getByRole("group", { name: "Фрукты" })).toBeFocused();

  await button(page, "Удалить Фрукты").click();
  await button(page, "Да, удалить").click();
  await expect(sets(page)).toHaveCount(0);
  await expect(region(page).getByRole("heading")).toBeFocused();
  await expect(status(page, "Удалено: «Фрукты».")).toHaveCount(1);
});

test("saving here keeps what another tab assigned and changed", async ({ page, playwright }) => {
  const codes = [await studentCode(playwright), await studentCode(playwright)];
  await openAsTeacher(page);
  await add(page, codes[0]!, "Ира");
  await add(page, codes[1]!, "Олег");
  await addSet(page, "Еда");
  await button(page, "Карточки Еда").click();
  await addCard(page, "apple", "яблоко");
  const other = await secondTab(page);
  await button(page, "Назначить Еда").click();
  await button(page, "Изменить apple").click();

  await button(other, "Назначить Еда").click();
  await other.getByRole("checkbox", { name: "Ира" }).check();
  await button(other, "Сохранить").click();
  await expect(sets(other)).toContainText("Ученики: Ира");
  await button(other, "Карточки Еда").click();
  await button(other, "Изменить apple").click();
  await back(other).first().fill("яблочко");
  await button(other, "Сохранить").click();
  await expect(button(other, "Изменить apple")).toBeFocused();

  await page.getByRole("checkbox", { name: "Олег" }).check();
  await button(page, "Сохранить").first().click();
  await expect(sets(page)).toContainText("Ученики: Ира, Олег");
  await front(page).first().fill("Apples");
  await button(page, "Сохранить").click();
  await expect(cards(page)).toContainText("Apples");
  await expect(cards(page)).toContainText("яблочко");
});

test("a lost answer shows the stored card, and one submit sends one request", async ({ page }) => {
  await openAsTeacher(page);
  await addSet(page, "Еда");
  await button(page, "Карточки Еда").click();
  let posts = 0;
  await page.route("**/card-sets/*/cards", async (route) => {
    posts += 1;
    await route.fetch();
    await route.abort();
  });
  await front(page).fill("apple");
  await back(page).fill("яблоко");
  await back(page).evaluate((input: HTMLInputElement) => {
    input.form?.requestSubmit();
    input.form?.requestSubmit();
  });

  await expect(region(page).getByRole("alert")).toContainText("Не удалось связаться с сервером.");
  await expect(cards(page)).toHaveCount(1);
  expect(posts).toBe(1);
});

test("long texts fit a narrow screen", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await openAsTeacher(page);
  const title = "Б".repeat(80);
  await addSet(page, title);
  await button(page, `Карточки ${title}`).click();
  await addCard(page, "w".repeat(200), "п".repeat(200));
  await expect(cards(page)).toHaveCount(1);
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(await overflow()).toBeLessThanOrEqual(0);
  await button(page, `Изменить ${"w".repeat(200)}`).click();
  expect(await overflow()).toBeLessThanOrEqual(0);
});

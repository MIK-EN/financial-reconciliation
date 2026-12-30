import { expect, type Page, type Route, test } from "@playwright/test";
import { openAsTeacher, ORIGIN, status } from "./mentor-students-helper";

test.use({ baseURL: ORIGIN });

const region = (page: Page) => page.getByRole("region", { name: "Карточки" });
const cards = (page: Page) => page.getByRole("list", { name: /^Карточки блока/ }).getByRole("listitem");
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const front = (page: Page) => page.getByLabel("Слово", { exact: true });
const back = (page: Page) => page.getByLabel("Перевод", { exact: true });

async function addSet(page: Page, title: string) {
  await page.getByLabel("Название блока").fill(title);
  await button(page, "Добавить блок").click();
  await button(page, `Карточки ${title}`).click();
}

async function addCard(page: Page, word: string) {
  const form = page.getByRole("group").filter({ visible: true }).last();
  await form.getByLabel("Слово", { exact: true }).last().fill(word);
  await form.getByLabel("Перевод", { exact: true }).last().fill("перевод");
  await form.getByLabel("Перевод", { exact: true }).last().press("Enter");
  await expect(button(page, `Изменить ${word}`)).toBeVisible();
}

/** The next request of this method waits until the test answers it. */
async function hold(page: Page, url: string, method: string) {
  let caught: (route: Route) => void = () => {};
  const held = new Promise<Route>((done) => (caught = done));
  await page.route(url, (route) => (route.request().method() === method ? caught(route) : route.fallback()));
  return held;
}

test("a late end of a deletion keeps what was done meanwhile", async ({ page }) => {
  await openAsTeacher(page);
  await addSet(page, "Еда");
  await addCard(page, "apple");
  const held = hold(page, "**/card-sets/*/cards/*", "DELETE");
  await button(page, "Удалить apple").click();
  await button(page, "Да, удалить").click();
  const route = await held;
  await addCard(page, "plum");
  await button(page, "Изменить plum").click();
  await front(page).first().fill("plums");
  await route.fallback();

  await expect(cards(page)).toHaveCount(1);
  await expect(front(page).first()).toHaveValue("plums");
});

test("a folded set keeps its forms and hears the answers", async ({ page }) => {
  await openAsTeacher(page);
  await addSet(page, "Еда");
  const fold = button(page, "Карточки Еда");
  const send = async (status: number, code: string) => {
    const held = hold(page, "**/card-sets/*/cards", "POST");
    await back(page).press("Enter");
    const route = await held;
    await fold.click();
    await expect(front(page)).toBeHidden();
    const answered = page.waitForResponse((response) => response.request().method() === "POST");
    await route.fulfill({ status, json: { code, message: "x" } });
    await (await answered).finished();
  };
  await front(page).fill("apple");
  await back(page).fill("яблоко");
  await send(409, "card_exists");
  await fold.click();
  await expect(front(page)).toHaveValue("apple");
  await expect(region(page).getByRole("alert")).toHaveText("Такая карточка в этом блоке уже есть.");

  await send(401, "authentication_required");
  await expect(page.getByRole("heading", { name: "Войти", exact: true })).toBeVisible();
});

test("a card of a set deleted elsewhere takes the set off the screen", async ({ page }) => {
  await openAsTeacher(page);
  for (const [title, word] of [["Еда", "apple"], ["Дом", "door"]] as const) {
    await addSet(page, title);
    await addCard(page, word);
    await button(page, `Карточки ${title}`).click();
  }
  const other = await page.context().newPage();
  await other.goto("/account");
  for (const title of ["Еда", "Дом"]) {
    await button(other, `Удалить ${title}`).click();
    await expect(region(other).getByText("Вместе с блоком удалятся и его карточки: 1.")).toBeVisible();
    await button(other, "Да, удалить").click();
    await expect(button(other, `Удалить ${title}`)).toHaveCount(0);
  }

  const gone = async (title: string) => {
    await expect(status(page, "Этого блока уже нет в списке.")).toHaveCount(1);
    await expect(button(page, `Карточки ${title}`)).toHaveCount(0);
    await expect(region(page).getByRole("heading")).toBeFocused();
  };
  await button(page, "Карточки Еда").click();
  await button(page, "Изменить apple").click();
  await front(page).first().fill("apples");
  await button(page, "Сохранить").click();
  await gone("Еда");
  await button(page, "Карточки Дом").click();
  await button(page, "Удалить door").click();
  await button(page, "Да, удалить").click();
  await gone("Дом");
});

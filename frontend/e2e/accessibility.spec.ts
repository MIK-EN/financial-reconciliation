import { expect, type Page, test } from "@playwright/test";

async function expectNoHorizontalOverflow(page: Page) {
  const hasHorizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(hasHorizontalOverflow).toBe(false);
}

test("keyboard goes from the skip link to a reader on a mobile viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");

  // Wait for the app to render before tabbing; otherwise Tab fires before the form exists.
  await expect(page.getByRole("radio", { name: "Ссылка" })).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Перейти к содержанию" })).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("radio", { name: "Ссылка" })).toBeFocused();
  await expectNoHorizontalOverflow(page);

  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("radio", { name: "Текст" })).toBeChecked();
  await page.keyboard.press("Tab");
  const field = page.getByLabel("Текст на английском");
  await expect(field).toBeFocused();
  await field.pressSequentially("We deployed the service today.");
  const submit = page.getByRole("button", { name: "Начать чтение" });
  await submit.focus();
  await page.keyboard.press("Enter");

  await expect(page.locator("[lang='en'].reader-body")).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

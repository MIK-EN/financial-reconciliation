import { expect, type Locator, type Page, test } from "@playwright/test";

import { sentenceAround } from "../src/reader/sentence";

const TEXT =
  "We deployed the service.\n\nCall `connect()` before retrying.\n\n```\nnpm run build\n```\n\nRestart the worker.";

type Meaning = { translation: string; source: "glossary" | "wiktionary" };

async function readText(page: Page, text: string = TEXT) {
  await page.goto("/");
  await page.locator("label.import-mode", { hasText: "Текст" }).click();
  await page.getByLabel("Текст на английском").fill(text);
  await page.getByRole("button", { name: "Начать чтение" }).click();
  await expect(page.locator("[lang='en'].reader-body")).toBeVisible();
}

/** Answers GET /dictionary/{lemma} from a table; unknown lemmas get an empty entry. */
async function mockDictionary(page: Page, table: Record<string, Meaning[]>, seen: string[] = []) {
  await page.route("**/api/v1/reader/dictionary/*", (route) => {
    const lemma = decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop() ?? "");
    seen.push(lemma);
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ lemma, meanings: table[lemma] ?? [] }),
    });
  });
}

function longText(paragraphs: number): string {
  return Array.from(
    { length: paragraphs },
    (_, index) => `Paragraph ${index}. The server returns a list of items and every available result.`,
  ).join("\n\n");
}

const word = (page: Page, name: string): Locator =>
  page.locator("[lang='en'].reader-body").getByRole("button", { name, exact: true });

const dialog = (page: Page): Locator => page.getByRole("dialog");

const DEPLOY: Record<string, Meaning[]> = {
  deploy: [
    { translation: "развёртывать", source: "glossary" },
    { translation: "размещать", source: "wiktionary" },
  ],
};

test("a click opens a popup with the translation, the source and the reader footer", async ({ page }) => {
  await mockDictionary(page, DEPLOY);
  await readText(page);
  await word(page, "deployed").click();

  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page)).toHaveAccessibleName(/deployed/);
  await expect(dialog(page).getByText("развёртывать")).toBeVisible();
  await expect(dialog(page).getByText("размещать")).toBeVisible();
  await expect(dialog(page).getByText("IT", { exact: true })).toBeVisible();
  await expect(dialog(page).getByText("Викисловарь", { exact: true })).toBeVisible();
  // The inflected form and its lemma are both shown.
  await expect(dialog(page).locator("[lang='en']").first()).toContainText("deployed");
  await expect(dialog(page).locator(".word-popup-head")).toHaveText("deployed → deploy");
  await expect(word(page, "deployed")).toHaveAttribute("aria-expanded", "true");
  // DR16: the open word is filled with the marker colour.
  expect(await word(page, "deployed").evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(
    "rgb(255, 224, 122)",
  );
  await expect(page.getByText("Словарь: Wiktionary, CC BY-SA 4.0")).toBeVisible();
  // A guest is offered the sign-in route; the saving itself is covered in reader-save.spec.ts.
  await expect(dialog(page).getByRole("button", { name: "Войти и сохранить" })).toBeVisible();
  // The word points at its dialog, and the dialog is described by the translations.
  const id = await dialog(page).getAttribute("id");
  await expect(word(page, "deployed")).toHaveAttribute("aria-controls", id ?? "");
  const describedBy = (await dialog(page).getAttribute("aria-describedby")) ?? "";
  await expect(page.locator(`[id="${describedBy}"]`)).toContainText("развёртывать");
});

test("a double click selects the word and leaves its popup open", async ({ page }) => {
  await mockDictionary(page, DEPLOY);
  await readText(page);
  expect(await word(page, "deployed").evaluate((el) => el.tagName)).toBe("SPAN");
  await word(page, "deployed").dblclick();
  expect(await page.evaluate(() => window.getSelection()?.toString().trim())).toBe("deployed");
  // The second click of the double click ends with a selection: it must not toggle the popup.
  await expect(dialog(page)).toBeVisible();
});

test("a second click on the open word closes its popup", async ({ page }) => {
  await mockDictionary(page, DEPLOY);
  await readText(page);
  await word(page, "deployed").click();
  await expect(dialog(page)).toBeVisible();
  await word(page, "deployed").click();
  await expect(dialog(page)).toHaveCount(0);
});

test("Enter opens the popup and Escape closes it and returns focus to the word", async ({ page }) => {
  await mockDictionary(page, DEPLOY);
  await readText(page);
  await word(page, "deployed").focus();
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page).getByText("развёртывать")).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect(word(page, "deployed")).toBeFocused();
  await expect(word(page, "deployed")).toHaveAttribute("aria-expanded", "false");
});

test("a click outside closes the popup", async ({ page }) => {
  await mockDictionary(page, DEPLOY);
  await readText(page);
  await word(page, "deployed").click();
  await expect(dialog(page)).toBeVisible();
  await page.getByRole("heading", { level: 1 }).click();
  await expect(dialog(page)).toHaveCount(0);
});

test("the popup is 360 px wide, below the word, and does not move the text", async ({ page }) => {
  await mockDictionary(page, DEPLOY);
  await readText(page);
  const paragraph = page.locator("[data-paragraph='1']");
  const before = await paragraph.boundingBox();
  await word(page, "deployed").click();
  await expect(dialog(page).getByText("развёртывать")).toBeVisible();

  const box = await dialog(page).boundingBox();
  const target = await word(page, "deployed").boundingBox();
  expect(box?.width).toBe(360);
  expect(box?.y ?? 0).toBeGreaterThanOrEqual((target?.y ?? 0) + (target?.height ?? 0));
  expect(await paragraph.boundingBox()).toEqual(before);
});

test("a word missing from the dictionary offers a field for the own translation", async ({ page }) => {
  await mockDictionary(page, {});
  await readText(page);
  await word(page, "worker").click();
  await expect(dialog(page)).toContainText("В словаре нет — впишите свой перевод");
  const field = dialog(page).getByLabel("Ваш перевод");
  await field.fill("работник");
  await expect(field).toHaveValue("работник");
});

test("a failed lookup shows an error and «Повторить» loads the entry", async ({ page }) => {
  let failing = true;
  await page.route("**/api/v1/reader/dictionary/*", (route) => {
    if (failing) return route.fulfill({ status: 500, body: "{}" });
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ lemma: "deploy", meanings: DEPLOY.deploy }),
    });
  });
  await readText(page);
  await word(page, "deployed").click();
  await expect(dialog(page)).toContainText("Не удалось загрузить");
  failing = false;
  await dialog(page).getByRole("button", { name: "Повторить" }).click();
  await expect(dialog(page).getByText("развёртывать")).toBeVisible();
  await expect(dialog(page)).not.toContainText("Не удалось загрузить");
});

test("a slow lookup shows skeletons", async ({ page }) => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/v1/reader/dictionary/*", async (route) => {
    await gate;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ lemma: "deploy", meanings: DEPLOY.deploy }),
    });
  });
  await readText(page);
  await word(page, "deployed").click();
  await expect(dialog(page).locator(".skeleton")).toHaveCount(2);
  release();
  await expect(dialog(page).getByText("развёртывать")).toBeVisible();
  await expect(dialog(page).locator(".skeleton")).toHaveCount(0);
});

test("a quick switch to another word never shows the previous translation", async ({ page }) => {
  let releaseFirst: () => void = () => undefined;
  const first = new Promise<void>((resolve) => (releaseFirst = resolve));
  await page.route("**/api/v1/reader/dictionary/*", async (route) => {
    const lemma = new URL(route.request().url()).pathname.split("/").pop();
    if (lemma === "deploy") await first;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        lemma,
        meanings: [{ translation: lemma === "deploy" ? "СТАРЫЙ" : "рабочий", source: "glossary" }],
      }),
    });
  });
  await readText(page);
  await word(page, "deployed").click();
  await word(page, "worker").click();
  await expect(dialog(page).getByText("рабочий")).toBeVisible();
  releaseFirst();
  // Give the late response time to (wrongly) land.
  await page.waitForTimeout(300);
  await expect(dialog(page).getByText("рабочий")).toBeVisible();
  await expect(page.getByText("СТАРЫЙ")).toHaveCount(0);
});

test("an answered lookup is cached for the session", async ({ page }) => {
  const seen: string[] = [];
  await mockDictionary(page, DEPLOY, seen);
  await readText(page);
  await word(page, "deployed").click();
  await expect(dialog(page).getByText("развёртывать")).toBeVisible();
  // The dev build mounts effects twice, so count requests after the first answer.
  const afterFirst = seen.length;
  await page.keyboard.press("Escape");
  await word(page, "deployed").click();
  await expect(dialog(page).getByText("развёртывать")).toBeVisible();
  await page.waitForTimeout(200);
  expect(seen.length).toBe(afterFirst);
  expect(new Set(seen)).toEqual(new Set(["deploy"]));
});

test("the article is one Tab stop; arrows move between words and paragraphs", async ({ page }) => {
  await mockDictionary(page, DEPLOY);
  await readText(page);
  const words = page.locator("[lang='en'].reader-body [role='button']");
  await expect(words.first()).toBeVisible();
  const zeroes = await words.evaluateAll((els) => els.filter((el) => el.tabIndex === 0).length);
  expect(zeroes).toBe(1);

  await page.getByRole("heading", { level: 1 }).focus();
  let reached = false;
  for (let step = 0; step < 6 && !reached; step += 1) {
    await page.keyboard.press("Tab");
    reached = await page.evaluate(() => document.activeElement?.getAttribute("role") === "button");
  }
  expect(reached).toBe(true);
  await expect(word(page, "We")).toBeFocused();

  await page.keyboard.press("ArrowRight");
  await expect(word(page, "deployed")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(word(page, "We")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(word(page, "Call")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  // The code block has no words: the next paragraph with words is the last one.
  await expect(word(page, "Restart")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(word(page, "Call")).toBeFocused();

  // One more Tab leaves the article instead of stepping to the next word.
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => document.activeElement?.getAttribute("role"))).not.toBe("button");
  // Coming back, focus lands on the last active word.
  await page.keyboard.press("Shift+Tab");
  await expect(word(page, "Call")).toBeFocused();
});

test("code is not a clickable word", async ({ page }) => {
  await mockDictionary(page, DEPLOY);
  await readText(page);
  const article = page.locator("[lang='en'].reader-body");
  await expect(article.locator("code", { hasText: "connect()" })).toBeVisible();
  await expect(article.getByRole("button", { name: /connect|npm|build/ })).toHaveCount(0);
  await article.locator("code", { hasText: "connect()" }).click();
  await article.locator("pre").click();
  await expect(dialog(page)).toHaveCount(0);
});

test("on a phone the popup is a bottom sheet that leaves the word visible", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await mockDictionary(page, { worker: [{ translation: "рабочий", source: "glossary" }] });
  const filler = Array.from({ length: 14 }, (_, i) => `Paragraph ${i} keeps the server running every day.`);
  await readText(page, `${filler.join("\n\n")}\n\nRestart the worker.`);
  const target = word(page, "worker");
  await target.scrollIntoViewIfNeeded();
  await target.click();
  await expect(dialog(page).getByText("рабочий")).toBeVisible();

  const sheet = await dialog(page).boundingBox();
  expect(sheet?.width).toBe(375);
  expect(sheet?.height ?? 999).toBeLessThanOrEqual(667 / 2);
  expect((sheet?.y ?? 0) + (sheet?.height ?? 0)).toBe(667);
  await expect
    .poll(async () => {
      const box = await target.boundingBox();
      return (box?.y ?? 9999) + (box?.height ?? 0);
    })
    .toBeLessThanOrEqual(sheet?.y ?? 0);
  expect(await target.boundingBox().then((b) => b?.y ?? -1)).toBeGreaterThanOrEqual(0);
});

test("Tab cycles inside the open dialog instead of leaving for the page", async ({ page }) => {
  await mockDictionary(page, {});
  await readText(page);
  await word(page, "worker").focus();
  await page.keyboard.press("Enter");
  await expect(dialog(page).getByLabel("Ваш перевод")).toBeVisible();
  const inside = () => page.evaluate(() => document.activeElement?.closest("[role='dialog']") !== null);
  for (let step = 0; step < 3; step += 1) {
    await page.keyboard.press("Tab");
    expect(await inside()).toBe(true);
  }
  await page.keyboard.press("Shift+Tab");
  expect(await inside()).toBe(true);
});

test("Tab stays on a dialog that has nothing to focus", async ({ page }) => {
  // While the lookup is loading the dialog has no control at all.
  await page.route("**/api/v1/reader/dictionary/*", () => new Promise(() => undefined));
  await readText(page);
  await word(page, "deployed").focus();
  await page.keyboard.press("Enter");
  await expect(dialog(page).locator(".skeleton")).toHaveCount(2);
  await page.keyboard.press("Tab");
  await expect(dialog(page)).toBeFocused();
});

test("loading, empty and failed answers are announced through a status region", async ({ page }) => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/v1/reader/dictionary/*", async (route) => {
    await gate;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ lemma: "worker", meanings: [] }),
    });
  });
  await readText(page);
  await word(page, "worker").click();
  await expect(dialog(page).getByRole("status")).toContainText("Загружаем перевод");
  release();
  await expect(dialog(page).getByRole("status")).toContainText("В словаре нет");
});

test("an error answer is announced through a status region", async ({ page }) => {
  await page.route("**/api/v1/reader/dictionary/*", (route) => route.fulfill({ status: 500, body: "{}" }));
  await readText(page);
  await word(page, "worker").click();
  await expect(dialog(page).getByRole("status")).toContainText("Не удалось загрузить");
});

test("a 422 answer reads as «not in the dictionary» without retries", async ({ page }) => {
  const seen: string[] = [];
  await page.route("**/api/v1/reader/dictionary/*", (route) => {
    seen.push(route.request().url());
    return route.fulfill({ status: 422, contentType: "application/json", body: "{}" });
  });
  await readText(page);
  await word(page, "worker").click();
  await expect(dialog(page)).toContainText("В словаре нет");
  await expect(dialog(page).getByRole("button", { name: "Повторить" })).toHaveCount(0);
  const count = seen.length;
  await page.waitForTimeout(300);
  expect(seen.length).toBe(count);
});

test("ArrowLeft on the first word and ArrowRight on the last stay put and are not swallowed", async ({ page }) => {
  await mockDictionary(page, DEPLOY);
  await readText(page);
  await page.evaluate(() => {
    (window as unknown as { prevented: boolean[] }).prevented = [];
    window.addEventListener("keydown", (event) =>
      (window as unknown as { prevented: boolean[] }).prevented.push(event.defaultPrevented),
    );
  });
  const prevented = () =>
    page.evaluate(() => (window as unknown as { prevented: boolean[] }).prevented.at(-1));

  await word(page, "We").focus();
  await page.keyboard.press("ArrowLeft");
  await expect(word(page, "We")).toBeFocused();
  expect(await prevented()).toBe(false);
  await page.keyboard.press("ArrowRight");
  expect(await prevented()).toBe(true);

  await word(page, "worker").focus();
  await page.keyboard.press("ArrowRight");
  await expect(word(page, "worker")).toBeFocused();
  expect(await prevented()).toBe(false);
  // The last paragraph: ArrowDown has nowhere to go, so the page may scroll on.
  await page.keyboard.press("ArrowDown");
  await expect(word(page, "worker")).toBeFocused();
  expect(await prevented()).toBe(false);
});

test("a popup near the bottom edge opens above the word", async ({ page }) => {
  await mockDictionary(page, DEPLOY);
  await readText(page, longText(30));
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const target = page.locator("[lang='en'].reader-body [data-word]").last();
  await target.click();
  await expect(dialog(page)).toBeVisible();
  const box = await dialog(page).boundingBox();
  const rect = await target.boundingBox();
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(rect?.y ?? 0);
  expect(box?.y ?? -1).toBeGreaterThanOrEqual(0);
});

test("a popup for a word at the right edge is pulled back inside the screen", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 900 });
  await mockDictionary(page, DEPLOY);
  await readText(page, longText(3));
  const index = await page.evaluate(() => {
    const words = Array.from(document.querySelectorAll<HTMLElement>("[data-word]"));
    return words.findIndex((el) => el.getBoundingClientRect().left > 450);
  });
  expect(index).toBeGreaterThan(-1);
  await page.locator(`[data-word="${index}"]`).click();
  await expect(dialog(page)).toBeVisible();
  const box = await dialog(page).boundingBox();
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(800 - 8);
});

test("the popup fades in over 150 ms, and not at all with reduced motion", async ({ page }) => {
  await mockDictionary(page, DEPLOY);
  await readText(page);
  await word(page, "deployed").click();
  const style = () => dialog(page).evaluate((el) => {
    const css = getComputedStyle(el);
    return [css.animationName, css.animationDuration];
  });
  expect(await style()).toEqual(["word-popup-in", "0.15s"]);
  await page.keyboard.press("Escape");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await word(page, "deployed").click();
  expect((await style())[0]).toBe("none");
});

test("the real dictionary, without mocks, translates «branch»", async ({ page }) => {
  // No mocks: the test database holds the imported dictionary.
  await readText(page, "Create a new branch.");
  await word(page, "branch").click();
  await expect(dialog(page).getByText("ветка")).toBeVisible();
  await expect(dialog(page).getByText("IT", { exact: true })).toBeVisible();
});

test("the sheet survives a touch scroll but closes on a tap outside", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await mockDictionary(page, DEPLOY);
  await readText(page);
  await word(page, "deployed").click();
  await expect(dialog(page).getByText("развёртывать")).toBeVisible();
  // A scroll gesture starts with a pointerdown but never ends in a click.
  await page.getByRole("heading", { level: 1 }).dispatchEvent("pointerdown");
  await expect(dialog(page)).toBeVisible();
  await page.getByRole("heading", { level: 1 }).click();
  await expect(dialog(page)).toHaveCount(0);
});

test("opening the sheet does not change the page height or the reading position", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await mockDictionary(page, DEPLOY);
  await readText(page, longText(30));
  const height = () => page.evaluate(() => document.documentElement.scrollHeight);
  const before = await height();
  await word(page, "Paragraph").first().click();
  await expect(dialog(page)).toBeVisible();
  expect(await height()).toBe(before);
  expect(await page.locator("meta[name='viewport']").getAttribute("content")).toContain("viewport-fit=cover");
  const maxHeight = await dialog(page).evaluate((el) => parseFloat(getComputedStyle(el).maxHeight));
  expect(maxHeight).toBeLessThanOrEqual(667 / 2);
});

test("the roving stop starts at the restored paragraph and Tab keeps the position", async ({ page }) => {
  await mockDictionary(page, DEPLOY);
  const text = longText(60);
  await readText(page, text);
  await page.locator("[data-paragraph='40']").scrollIntoViewIfNeeded();
  await page.evaluate(() => document.querySelector("[data-paragraph='40']")?.scrollIntoView());
  const stored = () =>
    page.evaluate(() => {
      const key = Object.keys(localStorage).find((name) => name.startsWith("reader:position:"));
      return key === undefined ? null : localStorage.getItem(key);
    });
  await expect.poll(stored).toBe("40");

  await readText(page, text);
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  const scrolled = await page.evaluate(() => window.scrollY);
  expect(scrolled).toBeGreaterThan(1000);

  await page.keyboard.press("Tab");
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.closest("[data-paragraph]")?.getAttribute("data-paragraph")))
    .toBe("40");
  await page.waitForTimeout(400);
  expect(await stored()).toBe("40");
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(1000);
});

test("at 740 px the sheet already applies and the end of the article is not covered by it", async ({ page }) => {
  await page.setViewportSize({ width: 740, height: 800 });
  await mockDictionary(page, { worker: [{ translation: "рабочий", source: "glossary" }] });
  const filler = Array.from({ length: 14 }, (_, i) => `Paragraph ${i} keeps the server running every day.`);
  await readText(page, `${filler.join("\n\n")}\n\nRestart the worker.`);
  const target = word(page, "worker");
  await target.scrollIntoViewIfNeeded();
  await target.click();
  await expect(dialog(page).getByText("рабочий")).toBeVisible();

  const sheet = await dialog(page).boundingBox();
  expect(sheet?.width).toBe(740);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const last = page.locator("[data-paragraph]").last();
  await expect
    .poll(async () => {
      const box = await last.boundingBox();
      return (box?.y ?? 9999) + (box?.height ?? 0);
    })
    .toBeLessThanOrEqual(sheet?.y ?? 0);
});

test.describe("sentenceAround", () => {
  function tokens(text: string) {
    return text.split(/(\s+)/).map((t) => ({ t, lemma: /\s/.test(t) ? null : t.toLowerCase() }));
  }
  const at = (text: string, target: string) => {
    const list = tokens(text);
    return sentenceAround(list, list.findIndex((token) => token.t === target));
  };

  test("returns the sentence of the word", () => {
    expect(at("Wait here. Retry the call! Done.", "Retry")).toBe("Retry the call!");
  });

  test("does not split at abbreviations", () => {
    const text = "Use a flag, e.g. force, to skip it. Then retry vs. abort, i.e. stop.";
    expect(at(text, "skip")).toBe("Use a flag, e.g. force, to skip it.");
    expect(at(text, "abort,")).toBe("Then retry vs. abort, i.e. stop.");
  });

  test("keeps a window around the word in a very long sentence", () => {
    const filler = Array.from({ length: 300 }, (_, i) => `w${i}`);
    const text = `${filler.join(" ")} target ${filler.join(" ")}.`;
    const result = at(text, "target");
    expect(result.length).toBeLessThanOrEqual(500);
    expect(result).toContain("target");
  });
});

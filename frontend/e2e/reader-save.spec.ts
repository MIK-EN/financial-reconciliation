import { expect, type Locator, type Page, type Route, test } from "@playwright/test";

// No @types/node in the project: declare the one Node global the upload payload needs.
declare const Buffer: { from(value: string): never };

const TEXT =
  "We deployed the service.\n\nCall `connect()` before retrying.\n\n```\nnpm run build\n```\n\nRestart the worker.";
const CSRF = "e2e-account-csrf";
const ACCOUNT = {
  user_id: "00000000-0000-4000-8000-000000000001",
  username: "reader_e2e",
  csrf_token: CSRF,
  current_run_id: null,
  expires_at: "2030-01-01T00:00:00Z",
};
const DOCUMENT_ID = "00000000-0000-4000-8000-0000000000d1";

type Meaning = { translation: string; source: "glossary" | "wiktionary" };

const DEPLOY: Record<string, Meaning[]> = {
  deploy: [
    { translation: "развёртывать", source: "glossary" },
    { translation: "размещать", source: "wiktionary" },
  ],
};

async function readText(page: Page, text: string = TEXT) {
  await page.goto("/");
  await readTextHere(page, text);
}

async function readTextHere(page: Page, text: string = TEXT) {
  await page.locator("label.import-mode", { hasText: "Текст" }).click();
  await page.getByLabel("Текст на английском").fill(text);
  await page.getByRole("button", { name: "Начать чтение" }).click();
  await expect(page.locator("[lang='en'].reader-body")).toBeVisible();
}

const word = (page: Page, name: string): Locator =>
  page.locator("[lang='en'].reader-body").getByRole("button", { name, exact: true });
const popup = (page: Page): Locator => page.getByRole("dialog", { name: /Перевод слова/ });
const signIn = (page: Page): Locator => page.getByRole("dialog", { name: "Войти", exact: true });
const saveButton = (page: Page): Locator => popup(page).getByRole("button", { name: "Сохранить", exact: true });
const guestButton = (page: Page): Locator => popup(page).getByRole("button", { name: "Войти и сохранить" });

interface Calls {
  documents: { csrf: string | undefined; body: Record<string, unknown> }[];
  words: { lemma: string; csrf: string | undefined; body: Record<string, unknown> }[];
}

interface Options {
  /** Handles PUT /words/{lemma}; defaults to success. */
  putWord?: (route: Route, attempt: number) => Promise<void> | void;
  postDocument?: (route: Route) => Promise<void> | void;
  lemmas?: string[];
  signedIn?: boolean;
  meanings?: Record<string, Meaning[]>;
}

/** Replaces the dictionary and the whole bank API; the sign-in endpoint accepts any password. */
async function mockBank(page: Page, options: Options = {}): Promise<Calls> {
  const calls: Calls = { documents: [], words: [] };
  await page.route("**/api/v1/reader/dictionary/*", (route) => {
    const lemma = decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop() ?? "");
    return route.fulfill({ json: { lemma, meanings: (options.meanings ?? DEPLOY)[lemma] ?? [] } });
  });
  if (options.signedIn === true) {
    await page.route("**/api/v1/context", (route) =>
      route.fulfill({
        json: {
          anonymous_session_id: null,
          csrf_token: null,
          saved_run_ids: [],
          anonymous_run_id: null,
          account: ACCOUNT,
        },
      }),
    );
  }
  await page.route("**/api/v1/auth/login", (route) => route.fulfill({ status: 200, json: ACCOUNT }));
  await page.route("**/api/v1/reader/lemmas", (route) => route.fulfill({ json: { lemmas: options.lemmas ?? [] } }));
  await page.route("**/api/v1/reader/documents", async (route) => {
    // The end of the article lists the saved articles (GET): only saves are recorded.
    if (route.request().method() === "GET") return route.fulfill({ json: [] });
    calls.documents.push({
      csrf: route.request().headers()["x-csrf-token"],
      body: route.request().postDataJSON(),
    });
    if (options.postDocument !== undefined) return options.postDocument(route);
    return route.fulfill({ json: { id: DOCUMENT_ID } });
  });
  let attempt = 0;
  await page.route("**/api/v1/reader/words/*", async (route) => {
    attempt += 1;
    calls.words.push({
      lemma: decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop() ?? ""),
      csrf: route.request().headers()["x-csrf-token"],
      body: route.request().postDataJSON(),
    });
    if (options.putWord !== undefined) return options.putWord(route, attempt);
    return route.fulfill({ json: { id: "w1" } });
  });
  return calls;
}

async function logIn(page: Page) {
  await signIn(page).getByLabel("Логин").fill("reader_e2e");
  await signIn(page).getByLabel("Пароль").fill("correct horse 123");
  await signIn(page).getByRole("button", { name: "Войти", exact: true }).click();
}

/** DR11 asked to duplicate the waiting article in localStorage: deliberately not done, the word waits in memory. */
const storedKeys = (page: Page) => page.evaluate(() => Object.keys(window.localStorage));

test("a guest signs in over the reader and the word saves itself without leaving it", async ({ page }) => {
  const calls = await mockBank(page);
  await readText(page, TEXT);
  await page.evaluate(() => {
    (window as unknown as { __kept: boolean }).__kept = true;
  });
  await word(page, "deployed").click();
  await expect(popup(page).getByText("развёртывать")).toBeVisible();
  await guestButton(page).click();

  // The dialog is modal: it names itself, and the reader behind it is inert.
  await expect(signIn(page)).toBeVisible();
  await expect(signIn(page)).toHaveAttribute("aria-modal", "true");
  await expect(page.locator(".reader")).toHaveAttribute("inert", "");
  // The article is not copied into localStorage (nothing would read it back).
  expect((await storedKeys(page)).filter((key) => key.includes("pending"))).toEqual([]);

  await logIn(page);
  await expect(popup(page).getByText("✓ Сохранено")).toBeVisible();
  await expect(signIn(page)).toHaveCount(0);
  await expect(page.locator(".reader")).not.toHaveAttribute("inert", /.*/);
  // The document goes first (with the session's CSRF token), then the word with its sentence.
  expect(calls.documents).toHaveLength(1);
  expect(calls.documents[0]?.csrf).toBe(CSRF);
  expect(calls.documents[0]?.body).toMatchObject({ title: "We deployed the service.", text: TEXT });
  expect(calls.words).toEqual([
    {
      lemma: "deploy",
      csrf: CSRF,
      body: { translation: "развёртывать", document_id: DOCUMENT_ID, sentence: "We deployed the service." },
    },
  ]);
  // No reload, no navigation: the same page, the same reader, the word underlined.
  expect(await page.evaluate(() => (window as unknown as { __kept?: boolean }).__kept)).toBe(true);
  expect(new URL(page.url()).pathname).toBe("/");
  await expect(word(page, "deployed")).toHaveClass(/is-saved/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("We deployed the service.");
  await expect(popup(page).getByRole("button", { name: /Сохранить/ })).toHaveCount(0);
});

for (const how of ["Escape", "Отмена", "backdrop"] as const) {
  test(`${how} closes the sign-in dialog, returns the focus and drops the waiting word`, async ({ page }) => {
    const calls = await mockBank(page, {
      meanings: { ...DEPLOY, restart: [{ translation: "перезапускать", source: "glossary" }] },
    });
    await readText(page);
    await word(page, "deployed").click();
    await expect(popup(page).getByText("развёртывать")).toBeVisible();
    await guestButton(page).focus();
    await page.keyboard.press("Enter");
    await expect(signIn(page)).toBeVisible();
    await expect(signIn(page)).toBeFocused();

    if (how === "Escape") await page.keyboard.press("Escape");
    else if (how === "Отмена") await signIn(page).getByRole("button", { name: "Отмена" }).click();
    else await page.mouse.click(3, 3);

    await expect(signIn(page)).toHaveCount(0);
    // The popup stays open: the key and the click were the dialog's, not the popup's.
    await expect(popup(page)).toBeVisible();
    await expect(guestButton(page)).toBeFocused();
    expect(calls.documents).toHaveLength(0);
    expect(calls.words).toHaveLength(0);

    // The cancelled word is forgotten: signing in for another word saves only that one.
    await page.keyboard.press("Escape");
    await word(page, "Restart").click();
    await guestButton(page).click();
    await expect(signIn(page)).toBeFocused();
    await logIn(page);
    await expect(popup(page).getByText("✓ Сохранено")).toBeVisible();
    expect(calls.words.map((call) => call.lemma)).toEqual(["restart"]);
  });
}

test("Escape and the backdrop do nothing while a sign-in is in flight", async ({ page }) => {
  const calls = await mockBank(page);
  await page.route("**/api/v1/auth/login", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 500));
    await route.fulfill({ status: 200, json: ACCOUNT });
  });
  await readText(page);
  await word(page, "deployed").click();
  await guestButton(page).click();
  await logIn(page);
  await page.keyboard.press("Escape");
  await page.mouse.click(3, 3);
  await expect(signIn(page)).toBeVisible();

  await expect(popup(page).getByText("✓ Сохранено")).toBeVisible();
  expect(calls.words).toHaveLength(1);
});

test("a failed sign-in keeps the waiting word, the next one saves it", async ({ page }) => {
  const calls = await mockBank(page);
  let attempts = 0;
  await page.route("**/api/v1/auth/login", (route) => {
    attempts += 1;
    if (attempts === 1) {
      return route.fulfill({ status: 401, json: { code: "invalid_credentials", message: "no" } });
    }
    return route.fulfill({ status: 200, json: ACCOUNT });
  });
  await readText(page);
  await word(page, "deployed").click();
  await guestButton(page).click();
  await logIn(page);

  await expect(signIn(page).getByRole("alert")).toBeVisible();
  expect(calls.words).toHaveLength(0);

  await signIn(page).getByRole("button", { name: "Войти", exact: true }).click();
  await expect(popup(page).getByText("✓ Сохранено")).toBeVisible();
  expect(calls.words).toHaveLength(1);
});

test("a quick sign-in shares the guest session request with the Telegram setup", async ({ page }) => {
  await mockBank(page);
  let sessions = 0;
  let requested: () => void = () => undefined;
  const seen = new Promise<void>((resolve) => (requested = resolve));
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/v1/browser-session", async (route) => {
    sessions += 1;
    requested();
    await gate;
    await route.continue();
  });
  await readText(page);
  await word(page, "deployed").click();
  await guestButton(page).click();
  await seen;
  // The session request is held: signing in now used to start a second one (refused with 403).
  await logIn(page);
  await expect(signIn(page).getByRole("button", { name: "Входим…" })).toBeVisible();
  release();

  await expect(popup(page).getByText("✓ Сохранено")).toBeVisible();
  expect(sessions).toBe(1);
});

test("Tab and Shift+Tab stay inside the sign-in dialog", async ({ page }) => {
  await mockBank(page);
  await readText(page);
  await word(page, "deployed").click();
  await guestButton(page).click();
  await expect(signIn(page)).toBeFocused();
  const inside = () => page.evaluate(() => document.activeElement?.closest("[role='dialog']") !== null);

  for (let step = 0; step < 8; step += 1) {
    await page.keyboard.press("Tab");
    expect(await inside()).toBe(true);
  }
  await page.keyboard.press("Shift+Tab");
  expect(await inside()).toBe(true);
  // Backwards from the first control wraps to the last one.
  await signIn(page).getByLabel("Логин").focus();
  await page.keyboard.press("Shift+Tab");
  await expect(signIn(page).getByRole("button", { name: "Отмена" })).toBeFocused();
});

test("a signed-in reader saves a word from the keyboard alone and keeps the focus in the popup", async ({ page }) => {
  const calls = await mockBank(page, { signedIn: true });
  await readText(page);
  await word(page, "deployed").focus();
  await page.keyboard.press("Enter");
  await expect(popup(page).getByText("развёртывать")).toBeVisible();
  await expect(guestButton(page)).toHaveCount(0);

  // Tab walks the dialog's controls until the save button.
  for (let step = 0; step < 6; step += 1) {
    if (await saveButton(page).evaluate((button) => button === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(saveButton(page)).toBeFocused();
  await page.keyboard.press("Enter");

  await expect(popup(page).getByText("✓ Сохранено")).toBeVisible();
  expect(calls.words).toHaveLength(1);
  // The button left the page: the focus did not fall onto <body>.
  await expect(popup(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(word(page, "deployed")).toBeFocused();
  await expect(word(page, "deployed")).toHaveClass(/is-saved/);
});

test("a double click on «Сохранить» sends one document and one word", async ({ page }) => {
  const calls = await mockBank(page, {
    signedIn: true,
    putWord: async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      await route.fulfill({ json: { id: "w1" } });
    },
  });
  await readText(page);
  await word(page, "deployed").click();
  await expect(saveButton(page)).toBeVisible();
  await saveButton(page).dblclick();

  await expect(popup(page).getByText("✓ Сохранено")).toBeVisible();
  expect(calls.documents).toHaveLength(1);
  expect(calls.words).toHaveLength(1);
});

test("the 101st article shows «Удалите старую статью» and saves no word", async ({ page }) => {
  const calls = await mockBank(page, {
    signedIn: true,
    postDocument: (route) =>
      route.fulfill({ status: 409, json: { code: "document_limit", message: "Удалите старую статью" } }),
  });
  await readText(page);
  await word(page, "deployed").click();
  await saveButton(page).click();

  await expect(popup(page)).toContainText("Удалите старую статью");
  await expect(popup(page).getByRole("button", { name: "Повторить" })).toHaveCount(0);
  expect(calls.words).toHaveLength(0);
});

test("an expired session shows the sign-in dialog and the word is saved after the next sign-in", async ({ page }) => {
  const calls = await mockBank(page, {
    signedIn: true,
    postDocument: async (route) => {
      if (calls.documents.length === 1) {
        return route.fulfill({ status: 401, json: { code: "authentication_required", message: "no" } });
      }
      return route.fulfill({ json: { id: DOCUMENT_ID } });
    },
  });
  await readText(page);
  await word(page, "deployed").click();
  await saveButton(page).click();

  await expect(signIn(page)).toBeVisible();
  await logIn(page);

  await expect(popup(page).getByText("✓ Сохранено")).toBeVisible();
  expect(calls.words).toEqual([
    expect.objectContaining({ lemma: "deploy", body: expect.objectContaining({ translation: "развёртывать" }) }),
  ]);
});

test("two saves that meet an expired session are both saved after the next sign-in", async ({ page }) => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let posts = 0;
  const calls = await mockBank(page, {
    signedIn: true,
    meanings: { ...DEPLOY, restart: [{ translation: "перезапускать", source: "glossary" }] },
    // The first word finishes last: its answer must not overwrite the state of the second.
    putWord: async (route) => {
      if (route.request().url().endsWith("/deploy")) await new Promise((resolve) => setTimeout(resolve, 600));
      await route.fulfill({ json: { id: "w1" } });
    },
    postDocument: async (route) => {
      posts += 1;
      if (posts > 1) return route.fulfill({ json: { id: DOCUMENT_ID } });
      await gate;
      return route.fulfill({ status: 401, json: { code: "authentication_required", message: "no" } });
    },
  });
  await readText(page);
  await word(page, "deployed").click();
  await saveButton(page).click();
  await page.keyboard.press("Escape"); // the popup covers the next word
  await word(page, "Restart").click();
  await saveButton(page).click();
  release();

  await expect(signIn(page)).toBeVisible();
  await logIn(page);
  await expect.poll(() => calls.words.map((call) => call.lemma).sort()).toEqual(["deploy", "restart"]);
  // «deploy» answers last; the open popup is «restart» and still reports its own save.
  await expect(word(page, "deployed")).toHaveClass(/is-saved/);
  await expect(popup(page).getByText("✓ Сохранено")).toBeVisible();
});

test("a word already in the bank is underlined and its popup says so", async ({ page }) => {
  const calls = await mockBank(page, { signedIn: true, lemmas: ["deploy"] });
  await readText(page);
  await expect(word(page, "deployed")).toHaveClass(/is-saved/);
  await expect(word(page, "worker")).not.toHaveClass(/is-saved/);
  const underline = await word(page, "deployed").evaluate((el) => {
    const style = getComputedStyle(el);
    return [style.textDecorationLine, style.textDecorationThickness, style.backgroundColor];
  });
  expect(underline).toEqual(["underline", "3px", "rgba(0, 0, 0, 0)"]);

  await word(page, "deployed").click();
  await expect(popup(page).getByText("✓ В моих словах")).toBeVisible();
  await expect(popup(page).getByRole("button", { name: /Сохранить/ })).toHaveCount(0);
  expect(calls.words).toHaveLength(0);
});

test("a failed save shows «Не сохранилось» and «Повторить» saves the word", async ({ page }) => {
  const calls = await mockBank(page, {
    signedIn: true,
    putWord: (route, attempt) =>
      attempt === 1 ? route.fulfill({ status: 500, body: "{}" }) : route.fulfill({ json: { id: "w1" } }),
  });
  await readText(page);
  await word(page, "deployed").click();
  await saveButton(page).click();

  await expect(popup(page)).toContainText("Не сохранилось");
  await popup(page).getByRole("button", { name: "Повторить" }).click();
  await expect(popup(page).getByText("✓ Сохранено")).toBeVisible();
  await expect(popup(page)).not.toContainText("Не сохранилось");
  expect(calls.words).toHaveLength(2);
  // The article was already saved: the retry does not post it again.
  expect(calls.documents).toHaveLength(1);
});

test("the chosen meaning and an edited translation are what gets saved", async ({ page }) => {
  const calls = await mockBank(page, {
    signedIn: true,
    meanings: { ...DEPLOY, restart: [{ translation: "перезапускать", source: "glossary" }] },
  });
  await readText(page);
  await word(page, "deployed").click();
  await expect(popup(page).getByRole("radio")).toHaveCount(2);
  await expect(popup(page).getByRole("radio").first()).toBeChecked();
  await popup(page).getByRole("radio").nth(1).check();
  await saveButton(page).click();
  await expect(popup(page).getByText("✓ Сохранено")).toBeVisible();

  await word(page, "worker").click();
  await expect(popup(page).getByLabel("Ваш перевод")).toBeVisible();
  await popup(page).getByLabel("Ваш перевод").fill("  работник  ");
  await saveButton(page).click();
  await expect(popup(page).getByText("✓ Сохранено")).toBeVisible();

  // A single meaning has no radio, but its text can still be changed before saving.
  await word(page, "Restart").click();
  await expect(popup(page).getByRole("radio")).toHaveCount(0);
  await popup(page).getByRole("button", { name: "Изменить перевод" }).click();
  await expect(popup(page).getByLabel("Ваш перевод")).toHaveValue("перезапускать");
  await expect(popup(page).getByLabel("Ваш перевод")).toBeFocused();
  await popup(page).getByLabel("Ваш перевод").fill("перезапуск");
  await saveButton(page).click();
  await expect(popup(page).getByText("✓ Сохранено")).toBeVisible();
  expect(calls.words.map((call) => [call.lemma, call.body.translation])).toEqual([
    ["deploy", "размещать"],
    ["worker", "работник"],
    ["restart", "перезапуск"],
  ]);
});

test("signing in through Telegram over the reader saves the word", async ({ page }) => {
  const calls = await mockBank(page);
  await page.route("**/api/v1/auth/telegram/nonce", (route) =>
    route.fulfill({ json: { nonce: "e2e-nonce", client_id: "123456789" } }),
  );
  await page.route("https://oauth.telegram.org/js/telegram-login.js*", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: 'window.Telegram = { Login: { auth(options, callback) { callback({ id_token: "e2e-id-token" }); } } };',
    }),
  );
  await page.route("**/api/v1/auth/telegram", (route) => route.fulfill({ status: 201, json: ACCOUNT }));
  await readText(page);
  await word(page, "deployed").click();
  await guestButton(page).click();
  await signIn(page).getByRole("button", { name: "Войти через Telegram" }).click();

  await expect(popup(page).getByText("✓ Сохранено")).toBeVisible();
  expect(calls.words).toHaveLength(1);
  expect(new URL(page.url()).pathname).toBe("/");
});

/** A throwaway account, made the way accounts.spec.ts makes one, then signed out. */
async function registerAndSignOut(page: Page, username: string) {
  await page.goto("/");
  await page.getByRole("button", { name: "Подобрать сложность" }).first().click();
  for (const name of ["file", "create", "new"]) {
    await page.getByRole("button", { name, exact: true }).first().click();
  }
  await page.getByRole("button", { name: "Продолжить" }).click();
  await page.getByRole("button", { name: "Все слова знакомы" }).click();
  await page.getByRole("button", { name: "Сохранить результат" }).click();
  await page.getByLabel("Логин").fill(username);
  await page.getByLabel("Пароль").fill("correct horse 123");
  await page.getByRole("button", { name: "Создать аккаунт" }).click();
  await expect(page).toHaveURL(/\/account$/);
  const loggedOut = page.waitForResponse((response) => response.url().includes("/api/v1/auth/logout"));
  await page.getByRole("button", { name: "Выйти" }).click();
  await loggedOut;

}

async function signInOverReader(page: Page, username: string) {
  await guestButton(page).click();
  await signIn(page).getByLabel("Логин").fill(username);
  await signIn(page).getByLabel("Пароль").fill("correct horse 123");
  await signIn(page).getByRole("button", { name: "Войти", exact: true }).click();
}

test("registered user: paste, tap, sign in with a password, the word is saved in place", async ({ page }) => {
  const username = `e2e_${Date.now()}_reader`;
  await registerAndSignOut(page, username);

  // Uneven blank lines, a trailing newline and code indented by 4 spaces and by a tab: the
  // article is saved as the text that was tokenized, so none of it is lost or turns into a fence.
  const text = `Release notes\n\n\n\nFirst, the branch is merged.\nCall \`connect()\` now.\n\n\`\`\`\nnpm run build\n\n\`\`\`\nThen the branch is deleted.\n\n    \`\`\`\n\tindented branch\n\n    \`\`\`\n\n\t\`\`\`\nthe last branch\n`;
  const extracted = page.waitForResponse((response) => response.url().endsWith("/reader/extract"));
  await readText(page, text);
  const article = await (await extracted).json();
  await page.evaluate(() => {
    (window as unknown as { __kept: boolean }).__kept = true;
  });

  await word(page, "branch").first().click();
  await expect(popup(page).getByText("ветка")).toBeVisible();
  await signInOverReader(page, username);

  await expect(popup(page).getByText("✓ Сохранено")).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __kept?: boolean }).__kept)).toBe(true);
  expect(new URL(page.url()).pathname).toBe("/");
  await expect(word(page, "branch").first()).toHaveClass(/is-saved/);
  await expect(word(page, "branch").nth(1)).toHaveClass(/is-saved/);

  const stored = await page.evaluate(async () => {
    const lemmas = await (await fetch("/api/v1/reader/lemmas")).json();
    const list = await (await fetch("/api/v1/reader/documents")).json();
    const document = await (await fetch(`/api/v1/reader/documents/${list[0].id}`)).json();
    const words = await (await fetch("/api/v1/reader/words")).json();
    return {
      lemmas,
      count: list.length,
      paragraphs: document.paragraphs,
      sha: document.text_sha256,
      words,
    };
  });
  expect(stored.lemmas.lemmas).toEqual(["branch"]);
  expect(stored.count).toBe(1);
  expect(stored.words).toHaveLength(1);
  expect(stored.words[0]).toMatchObject({
    lemma: "branch",
    translation: "ветка",
    sentence: "First, the branch is merged.",
    document_title: "Release notes",
  });
  // Round trip: the document the server holds tokenizes into exactly what the reader showed.
  expect(stored.paragraphs).toEqual(article.paragraphs);
  expect(article.text).toBe(text);
  expect(stored.sha).toBe(article.text_sha256);
});

test("a long article is cut for the reader and still saves", async ({ page }) => {
  const username = `e2e_${Date.now()}_long`;
  await registerAndSignOut(page, username);
  // Over the 120 KB cut, with quotes and line breaks that JSON doubles.
  // Three newlines between parts: gluing tokens back with two would give another text.
  const text = Array.from({ length: 4000 }, (_, index) => `Part ${index}: "the branch" is merged.`).join("\n\n\n");
  const extracted = page.waitForResponse((response) => response.url().endsWith("/reader/extract"));
  // A file, not the text field: Chrome stalls on filling a 140 KB textarea.
  await page.goto("/");
  await page.locator("label.import-mode", { hasText: "Файл" }).click();
  await page.getByLabel("Файл .txt или .md").setInputFiles({
    name: "long.txt",
    mimeType: "text/plain",
    buffer: Buffer.from(text),
  });
  await page.getByRole("button", { name: "Начать чтение" }).click();
  const article = await (await extracted).json();
  expect(article.truncated).toBe(true);
  await expect(page.getByText("Текст длинный: показана первая часть.")).toBeVisible();

  await word(page, "branch").first().click();
  await signInOverReader(page, username);
  await expect(popup(page).getByText("✓ Сохранено")).toBeVisible();
  const saved = await page.evaluate(async () => {
    const list = await (await fetch("/api/v1/reader/documents")).json();
    return list.map((item: { text_sha256: string }) => item.text_sha256);
  });
  expect(saved).toEqual([article.text_sha256]);
});

test("a guest run claimed by Telegram from the reader leaves a clean session for the next password sign-in", async ({
  page,
}) => {
  await mockBank(page);
  await page.route("https://oauth.telegram.org/js/telegram-login.js*", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: 'window.Telegram = { Login: { auth(options, callback) { callback({ id_token: "e2e-id-token" }); } } };',
    }),
  );
  await page.route("**/api/v1/auth/telegram/nonce", (route) =>
    route.fulfill({ json: { nonce: "e2e-nonce", client_id: "123456789" } }),
  );
  const telegram: { runId: string | null; claimed: unknown } = { runId: null, claimed: null };
  await page.route("**/api/v1/auth/telegram", async (route) => {
    telegram.runId = route.request().postDataJSON().run_id;
    // Claiming the run revokes the guest session: the run now belongs to the account and
    // the browser loses its guest cookie.
    const run = await (await page.request.get(`/api/v1/onboarding/${telegram.runId}`)).json();
    telegram.claimed = { ...run, saved_to_account: true };
    await page.context().clearCookies();
    return route.fulfill({ status: 201, json: { ...ACCOUNT, current_run_id: telegram.runId } });
  });
  await page.route("**/api/v1/onboarding/*", (route) =>
    route.request().method() === "GET" ? route.fulfill({ json: telegram.claimed }) : route.continue(),
  );
  const sessions: string[] = [];
  await page.route("**/api/v1/browser-session", async (route) => {
    const response = await route.fetch();
    sessions.push((await response.json()).csrf_token);
    await route.fulfill({ response });
  });
  let loginCsrf: string | undefined;
  await page.route("**/api/v1/auth/login", (route) => {
    loginCsrf = route.request().headers()["x-csrf-token"];
    return route.fulfill({ status: 200, json: ACCOUNT });
  });
  await page.route("**/api/v1/auth/logout", (route) => route.fulfill({ status: 204 }));

  // A finished guest run, then the reader.
  await page.goto("/");
  await page.getByRole("button", { name: "Подобрать сложность" }).first().click();
  for (const name of ["file", "create", "new"]) {
    await page.getByRole("button", { name, exact: true }).first().click();
  }
  await page.getByRole("button", { name: "Продолжить" }).click();
  await page.getByRole("button", { name: "Все слова знакомы" }).click();
  await expect(page.getByRole("heading", { name: /Рекомендуем начать с/ })).toBeVisible();
  await page.getByRole("link", { name: "English for Developers" }).click();
  await readTextHere(page);
  await word(page, "deployed").click();
  await guestButton(page).click();
  await signIn(page).getByRole("button", { name: "Войти через Telegram" }).click();
  await expect(popup(page).getByText("✓ Сохранено")).toBeVisible();
  expect(telegram.runId).toMatch(/^[0-9a-f-]{36}$/);
  const first = sessions.length;

  // Signed out, the old guest session is gone: a password sign-in must open a new one.
  await page.getByRole("button", { name: "На главную" }).click();
  await page.getByRole("button", { name: "Выйти" }).click();
  await page.getByRole("button", { name: "Войти" }).first().click();
  await page.getByLabel("Логин").fill("reader_e2e");
  await page.getByLabel("Пароль").fill("correct horse 123");
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await expect(page).toHaveURL(/\/account$/);
  expect(sessions.length).toBe(first + 1);
  expect(loginCsrf).toBe(sessions[sessions.length - 1]);
});

/**
 * T065 — US2 journeys against the full local stack (Supabase, API, Next.js): quickstart.md §4
 * rows "US2 Save", "US2 Blank", "US2 Failed save", "US2 Conflict"; plus the unsaved-changes
 * guard (ui-states #11) and T062's browser timing (Save → "Saved" < 2 s, SC-004).
 */
import AxeBuilder from "@axe-core/playwright";
import { type Browser, expect, type Page, test } from "@playwright/test";

import { signIn, signUpAndVerify } from "./helpers/auth";
import { uniqueEmail } from "./helpers/mailpit";

const SAVE_BUDGET_MS = 2000;

function badge(page: Page) {
  return page.locator("[data-status]");
}

function content(page: Page) {
  return page.getByRole("textbox", { name: "Note content" });
}

async function newAccount(page: Page, prefix: string, project: string): Promise<string> {
  const email = uniqueEmail(prefix, project);
  await signUpAndVerify(page, email);
  return email;
}

/** Create a note through the UI; returns its id. */
async function createNote(page: Page, title: string, body: string): Promise<string> {
  await page.goto("/app/notes/new");
  await page.getByPlaceholder("Title").fill(title);
  await content(page).click();
  await page.keyboard.type(body);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(badge(page)).toHaveText(/Saved/);
  await expect(page).toHaveURL(/\/app\/notes\/[0-9a-f-]{36}$/);
  return page.url().split("/").pop()!;
}

async function signedInPage(browser: Browser, email: string): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(page, email);
  await expect(page).toHaveURL(/\/app$/);
  return page;
}

test("US2 save: new note → Saved within 2 s → identical after reload", async ({ page }, info) => {
  await newAccount(page, "save", info.project.name);
  await expect(page.getByRole("heading", { name: "No notes yet" })).toBeVisible();
  await page.getByRole("link", { name: "New note" }).click();
  await expect(page).toHaveURL(/\/app\/notes\/new$/);

  await page.getByPlaceholder("Title").fill("Trip plan مرحبا");
  await content(page).click();
  await page.keyboard.type("Pack ");
  await page.getByRole("button", { name: "Bold" }).click();
  await page.keyboard.type("passport");
  await page.getByRole("button", { name: "Bold" }).click();
  await page.keyboard.press("Enter");
  await page.keyboard.type("نص عربي");
  await expect(badge(page)).toHaveText("Unsaved changes");

  const started = Date.now();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(badge(page)).toHaveText(/Saved/, { timeout: SAVE_BUDGET_MS });
  const elapsed = Date.now() - started;
  info.annotations.push({ type: "T062 save-to-saved ms", description: String(elapsed) });
  expect(elapsed).toBeLessThan(SAVE_BUDGET_MS);
  await expect(page).toHaveURL(/\/app\/notes\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await expect(badge(page)).toHaveText(/Saved/);
  await expect(page.getByText(/^Created .* · Last saved /)).toBeVisible();

  await page.reload();
  await expect(page.getByPlaceholder("Title")).toHaveValue("Trip plan مرحبا");
  await expect(content(page).locator("strong")).toHaveText("passport");
  await expect(content(page)).toContainText("نص عربي");
  await expect(badge(page)).toHaveAttribute("data-status", "clean");

  await page.getByRole("link", { name: "All notes" }).click();
  await expect(page.getByRole("list", { name: "Notes" }).getByRole("link")).toHaveCount(1);
  await expect(page.getByRole("list", { name: "Notes" })).toContainText("Trip plan مرحبا");

  // Back returns to the saved note, not to an empty new-note editor (US2 review).
  await page.goBack();
  await expect(page).toHaveURL(/\/app\/notes\/[0-9a-f-]{36}$/);
  await expect(page.getByPlaceholder("Title")).toHaveValue("Trip plan مرحبا");
  await expect(page.getByRole("heading", { name: "Edit note" })).toBeAttached();
});

test("an unsaved edit is never shown as saved, and is gone after reload", async ({
  page,
}, info) => {
  await newAccount(page, "unsaved", info.project.name);
  await createNote(page, "Original", "first body");

  await page.getByPlaceholder("Title").fill("Changed but not saved");
  await expect(badge(page)).toHaveText("Unsaved changes");

  page.once("dialog", (dialog) => void dialog.accept()); // the browser's "Leave site?" prompt
  await page.reload();
  await expect(page.getByPlaceholder("Title")).toHaveValue("Original");
  await expect(badge(page)).toHaveAttribute("data-status", "clean");
});

test("leaving with unsaved changes asks first: Stay keeps them, Discard leaves", async ({
  page,
}, info) => {
  await newAccount(page, "guard", info.project.name);
  await createNote(page, "Guarded", "body");
  await page.getByPlaceholder("Title").fill("Guarded, edited");

  await page.getByRole("link", { name: "All notes" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Discard unsaved changes?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Stay" }).click();
  await expect(page.getByPlaceholder("Title")).toHaveValue("Guarded, edited");

  await page.goBack();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Stay" }).click();
  await expect(page.getByPlaceholder("Title")).toHaveValue("Guarded, edited");

  await page.getByRole("link", { name: "All notes" }).click();
  await dialog.getByRole("button", { name: "Discard" }).click();
  await expect(page).toHaveURL(/\/app$/);
  await expect(page.getByRole("list", { name: "Notes" })).toContainText("Guarded");
  await expect(page.getByRole("list", { name: "Notes" })).not.toContainText("edited");
});

test("US2 failed save: offline → Couldn't save, draft kept → Retry when online", async ({
  page,
  context,
}, info) => {
  await newAccount(page, "offline", info.project.name);
  await createNote(page, "Offline test", "body");
  await page.getByPlaceholder("Title").fill("Saved after reconnecting");

  await context.setOffline(true);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(badge(page)).toHaveText("Couldn't save");
  const alert = page.getByRole("main").getByRole("alert");
  await expect(alert).toContainText("Couldn't save your note.");
  await expect(page.getByPlaceholder("Title")).toHaveValue("Saved after reconnecting");

  await context.setOffline(false);
  await alert.getByRole("button", { name: "Retry" }).click();
  await expect(badge(page)).toHaveText(/Saved/);
  await page.reload();
  await expect(page.getByPlaceholder("Title")).toHaveValue("Saved after reconnecting");
});

test("US2 conflict: two sessions → compare → Use my version → Save", async ({
  page,
  browser,
}, info) => {
  const email = await newAccount(page, "conflict", info.project.name);
  const noteId = await createNote(page, "Shared", "from the start");

  const other = await signedInPage(browser, email);
  await other.goto(`/app/notes/${noteId}`);
  await expect(other.getByPlaceholder("Title")).toHaveValue("Shared");

  // Session A saves first.
  await page.getByPlaceholder("Title").fill("Shared — edited in A");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(badge(page)).toHaveText(/Saved/);

  // Session B saves on the old version → conflict.
  await other.getByPlaceholder("Title").fill("Shared — edited in B");
  await other.getByRole("button", { name: "Save", exact: true }).click();
  const panel = other.getByRole("alertdialog", { name: "This note was changed somewhere else" });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("region", { name: "Latest saved version" })).toContainText(
    "edited in A",
  );
  await expect(panel.getByRole("region", { name: "Your version" })).toContainText("edited in B");

  // A is untouched until B deliberately saves again.
  await page.reload();
  await expect(page.getByPlaceholder("Title")).toHaveValue("Shared — edited in A");

  await panel.getByRole("button", { name: "Use my version" }).click();
  await expect(panel).toBeHidden();
  await expect(badge(other)).toHaveText("Unsaved changes");
  await other.getByRole("button", { name: "Save", exact: true }).click();
  await expect(badge(other)).toHaveText(/Saved/);

  await page.reload();
  await expect(page.getByPlaceholder("Title")).toHaveValue("Shared — edited in B");
  await other.context().close();
});

test("US2 blank: a blank title or content can't be saved", async ({ page }, info) => {
  await newAccount(page, "blank", info.project.name);
  await page.goto("/app/notes/new");
  await page.getByPlaceholder("Title").fill("   ");
  await expect(page.getByText("Title is required")).toBeVisible();
  await expect(page.getByText("Content is required")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();

  await page.getByPlaceholder("Title").fill("Has a title");
  await expect(page.getByText("Title is required")).toBeHidden();
  await content(page).click();
  await page.keyboard.type("and content");
  await expect(page.getByText("Content is required")).toBeHidden();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
});

test("notes pages have no detectable accessibility violations", async ({ page }, info) => {
  await newAccount(page, "a11y-notes", info.project.name);
  const empty = await new AxeBuilder({ page }).analyze();
  expect(empty.violations).toEqual([]);

  await createNote(page, "Accessible", "body text");
  await page.getByPlaceholder("Title").fill("");
  await expect(page.getByText("Title is required")).toBeVisible();
  const editor = await new AxeBuilder({ page }).analyze();
  expect(editor.violations).toEqual([]);

  await page.getByPlaceholder("Title").fill("Accessible");
  await page.getByRole("link", { name: "All notes" }).click();
  await expect(page.getByRole("list", { name: "Notes" })).toBeVisible();
  // Next.js 15 sets <title> just after a client-side navigation renders.
  await expect(page).toHaveTitle(/Notes/);
  const list = await new AxeBuilder({ page }).analyze();
  expect(list.violations).toEqual([]);
});

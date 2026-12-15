/**
 * T099 — US4 journey against the full local stack: quickstart.md §4 row "US4 Delete" (the
 * attachment part completes with US5). ui-states #15.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import { badge, createNote, newAccount } from "./helpers/notes";

// The journey signs up and creates two notes through the UI: allow 3× the default time.
test.slow();

test("US4 delete: Cancel keeps the note; Delete removes it from the list and its link", async ({
  page,
}, info) => {
  await newAccount(page, "delete", info.project.name);
  await createNote(page, "Keep me", "stays");
  const doomed = await createNote(page, "Delete me", "goes away");

  const menu = page.getByRole("button", { name: "More actions" });
  const notes = page.getByRole("list", { name: "Notes", exact: true });

  // Cancel (the default focus) keeps the note.
  await menu.click();
  await page.getByRole("menuitem", { name: "Delete note" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Delete permanently?" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  const axe = await new AxeBuilder({ page }).include('[role="alertdialog"]').analyze();
  expect(axe.violations).toEqual([]);
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/app/notes/${doomed}$`));

  // Delete removes it and goes back to the list, even with unsaved edits (no "Discard?").
  await page.getByPlaceholder("Title").fill("Delete me, edited");
  await expect(badge(page)).toHaveText("Unsaved changes");
  await menu.click();
  await page.getByRole("menuitem", { name: "Delete note" }).click();
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(page).toHaveURL(/\/app$/);
  await expect(page.getByText("Note deleted.")).toBeVisible();
  await expect(notes.getByText("Keep me")).toBeVisible();
  await expect(notes.getByText("Delete me")).toHaveCount(0);
  await expect(page.getByRole("alertdialog")).toHaveCount(0);

  // A direct link to the deleted note finds nothing.
  await page.goto(`/app/notes/${doomed}`);
  await expect(page.getByRole("heading", { name: "Note not found" })).toBeVisible();
});

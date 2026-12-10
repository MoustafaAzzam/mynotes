/**
 * T086 — US3 journeys against the full local stack: quickstart.md §4 rows "US3 Organize" and
 * "US3 Arabic search".
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

import { badge, createNote, newAccount } from "./helpers/notes";

/** The sidebar is beside the content at 1280 px and wider, a drawer below. */
async function sidebar(page: Page) {
  const opener = page.getByRole("button", { name: "Open sidebar" });
  if (await opener.isVisible()) {
    await opener.click();
    return page.getByRole("dialog");
  }
  return page.getByRole("complementary", { name: "Sidebar" });
}

/** Close the drawer if it is open (below 1280 px it covers the page). */
async function closeSidebar(page: Page) {
  const drawer = page.getByRole("dialog");
  if (await drawer.isVisible()) {
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
  }
}

// Each journey signs up and creates several notes through the UI: allow 3× the default time.
test.slow();

function titlesIn(page: Page, list: string) {
  return page
    .getByRole("list", { name: list, exact: true })
    .getByRole("link")
    .locator("span.font-medium");
}

test("US3 organize: pin, color and tags save only with Save; search, sort and tag filter", async ({
  page,
}, info) => {
  await newAccount(page, "organize", info.project.name);
  await createNote(page, "Bravo groceries", "milk and eggs");
  await createNote(page, "Alpha project", "plan the budget");
  const charlie = await createNote(page, "Charlie trip", "pack the passport");

  // Pin, color and a new tag make the editor dirty; leaving without Save keeps nothing.
  await page.goto(`/app/notes/${charlie}`);
  await page.getByRole("button", { name: "Pin note" }).click();
  await page.getByLabel("Color").selectOption("green");
  await page.getByRole("button", { name: "Tags", exact: true }).click();
  await page.getByLabel("Find or create a tag").fill("travel");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("list", { name: "Note tags" })).toContainText("travel");
  await page.keyboard.press("Escape");
  await expect(badge(page)).toHaveText("Unsaved changes");

  page.once("dialog", (dialog) => void dialog.accept()); // the browser's leave-page prompt
  await page.reload();
  await expect(page.getByRole("button", { name: "Pin note" })).toBeVisible();
  await expect(page.getByLabel("Color")).toHaveValue("");
  await expect(page.getByRole("list", { name: "Note tags" })).not.toContainText("travel");

  // Again, and Save this time. The tag already exists now.
  await page.getByRole("button", { name: "Pin note" }).click();
  await page.getByLabel("Color").selectOption("green");
  await page.getByRole("button", { name: "Tags", exact: true }).click();
  await page.getByRole("button", { name: "travel", exact: true }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(badge(page)).toHaveText(/Saved/);

  // The list: the pinned group comes first, with its pin, color and tag.
  await page.getByRole("main").getByRole("link", { name: "All notes" }).click();
  await expect(titlesIn(page, "Pinned notes")).toHaveText(["Charlie trip"]);
  const pinnedRow = page.getByRole("list", { name: "Pinned notes" });
  await expect(pinnedRow.getByRole("img", { name: "Color: green" })).toBeVisible();
  await expect(pinnedRow).toContainText("travel");
  await expect(titlesIn(page, "Notes")).toHaveText(["Alpha project", "Bravo groceries"]);

  // Sort by title, both directions; the pinned note stays first.
  await page.getByLabel("Sort by").selectOption("title");
  await expect(page).toHaveURL(/sort=title/);
  await page.getByRole("button", { name: "Descending order" }).click();
  await expect(page).toHaveURL(/order=asc/);
  await expect(titlesIn(page, "Notes")).toHaveText(["Alpha project", "Bravo groceries"]);
  await page.getByRole("button", { name: "Ascending order" }).click();
  await expect(titlesIn(page, "Notes")).toHaveText(["Bravo groceries", "Alpha project"]);
  await expect(titlesIn(page, "Pinned notes")).toHaveText(["Charlie trip"]);

  // Search a body word. The search stays in the box (never the address): it survives opening a
  // note and coming back, while the sort, which is in the address, survives a reload.
  const search = page.getByRole("searchbox", { name: "Search notes" });
  await search.fill("budget");
  await expect(titlesIn(page, "Notes")).toHaveText(["Alpha project"]);
  await expect(page.getByRole("list", { name: "Pinned notes" })).toHaveCount(0);
  await expect(page).not.toHaveURL(/q=/);
  await page.getByRole("link", { name: /Alpha project/ }).click();
  await expect(page.getByPlaceholder("Title")).toHaveValue("Alpha project");
  await page.goBack();
  await expect(search).toHaveValue("budget");
  await expect(titlesIn(page, "Notes")).toHaveText(["Alpha project"]);
  await page.reload();
  await expect(search).toHaveValue("");
  await expect(page).toHaveURL(/sort=title/);

  await search.fill("zebra");
  await expect(page.getByRole("status").filter({ hasText: "No notes match" })).toContainText(
    "No notes match “zebra”",
  );
  await page.getByRole("link", { name: "Clear search and filter" }).click();
  await expect(search).toHaveValue("");
  await expect(titlesIn(page, "Notes")).toHaveCount(2);

  // Filter by tag from the sidebar.
  const panel = await sidebar(page);
  await panel.getByRole("link", { name: /^travel/ }).click();
  await expect(page).toHaveURL(/tag=[0-9a-f-]{36}/);
  await expect(page.getByText("Tag: travel")).toBeVisible();
  await expect(titlesIn(page, "Pinned notes")).toHaveText(["Charlie trip"]);
  await expect(page.getByRole("list", { name: "Notes", exact: true })).toHaveCount(0);

  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});

test("US3 tags: rename and delete from the sidebar; deleting keeps the notes", async ({
  page,
}, info) => {
  await newAccount(page, "tags", info.project.name);
  await createNote(page, "Tagged note", "some text");
  await page.getByRole("button", { name: "Tags", exact: true }).click();
  await page.getByLabel("Find or create a tag").fill("draft");
  await page.getByRole("button", { name: "Create" }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(badge(page)).toHaveText(/Saved/);
  await page.getByRole("main").getByRole("link", { name: "All notes" }).click();
  // Let the move to the list finish first: the drawer closes on every navigation.
  await expect(page.getByRole("list", { name: "Notes", exact: true })).toContainText("draft");

  let panel = await sidebar(page);
  await panel.getByRole("button", { name: "Rename tag draft" }).click();
  await panel.getByLabel("New name for draft").fill("final");
  await panel.getByRole("button", { name: "Rename" }).click();
  await expect(page.getByText("Tag renamed to “final”")).toBeVisible();
  await closeSidebar(page);
  await expect(page.getByRole("list", { name: "Notes", exact: true })).toContainText("final");

  panel = await sidebar(page);
  await panel.getByRole("button", { name: "Delete tag final" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText("It will be removed from 1 note");
  await confirm.getByRole("button", { name: "Delete tag" }).click();
  await expect(page.getByText("Tag “final” deleted")).toBeVisible();
  // While the confirmation is open the drawer is hidden from assistive tech; wait for it to go.
  await expect(confirm).toBeHidden();
  await closeSidebar(page);
  await expect(page.getByRole("list", { name: "Notes", exact: true })).toContainText("Tagged note");
  await expect(page.getByRole("list", { name: "Notes", exact: true })).not.toContainText("final");
});

test("US3 Arabic search: plain matching in any script, right-to-left titles", async ({
  page,
}, info) => {
  await newAccount(page, "arabic", info.project.name);
  await createNote(page, "ملاحظات الاجتماع", "جدول الأعمال");
  await createNote(page, "Meeting ملخص", "مُرَاجَعَة");
  await page.goto("/app");

  const search = page.getByRole("searchbox", { name: "Search notes" });
  for (const [query, expected] of [
    ["الاجتماع", ["ملاحظات الاجتماع"]],
    ["ملخص", ["Meeting ملخص"]],
    ["meet", ["Meeting ملخص"]],
  ] as const) {
    await search.fill(query);
    await expect(titlesIn(page, "Notes")).toHaveText([...expected]);
  }
  // Plain matching: without the diacritics, "مراجعة" does not match "مُرَاجَعَة".
  await search.fill("مراجعة");
  await expect(page.getByRole("status").filter({ hasText: "No notes match" })).toBeVisible();

  await search.fill("");
  const arabicTitle = titlesIn(page, "Notes").filter({ hasText: "ملاحظات الاجتماع" });
  await expect(arabicTitle).toHaveAttribute("dir", "auto");
  expect(await arabicTitle.evaluate((el) => getComputedStyle(el).direction)).toBe("rtl");
});

test("US3 isolation: another account's notes never appear in its list or search", async ({
  page,
}, info) => {
  await newAccount(page, "isoA", info.project.name);
  await createNote(page, "Secret budget", "private");
  await page.getByRole("button", { name: /Account menu/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/);

  await newAccount(page, "isoB", info.project.name);
  await expect(page.getByRole("heading", { name: "No notes yet" })).toBeVisible();
  await createNote(page, "Mine only", "nothing secret");
  await page.goto("/app");
  await page.getByRole("searchbox", { name: "Search notes" }).fill("budget");
  await expect(page.getByRole("status").filter({ hasText: "No notes match" })).toBeVisible();
});

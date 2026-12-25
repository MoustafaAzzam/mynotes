/**
 * T126 — US6 journeys against the full local stack: quickstart.md §4 rows "US6 Profile" and
 * "US6 Delete account" (the job's part is covered by the backend's end-to-end test, which runs
 * it against the same local Storage and Auth). ui-states #16.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import { PASSWORD } from "./helpers/auth";
import { newAccount } from "./helpers/notes";

// Each journey signs up through the UI first: allow 3× the default time.
test.slow();

// A real 1×1 PNG, so the browser can decode and show it.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

test("US6 profile: name and avatar persist across reloads; removing restores the placeholder", async ({
  page,
}, info) => {
  const email = await newAccount(page, "profile", info.project.name);
  await page.goto("/app/profile");
  await expect(page.getByRole("heading", { name: "Profile", level: 1 })).toBeVisible();
  await expect(page.getByText(email, { exact: true }).last()).toBeVisible();
  await expect(page.getByRole("img", { name: "No avatar" })).toBeVisible();

  await page.getByLabel("Display name").fill("مصطفى Azzam");
  await page.getByRole("button", { name: "Save name" }).click();
  await expect(page.getByText("Name saved")).toBeVisible();

  await page
    .getByLabel("Choose avatar image")
    .setInputFiles({ name: "me.png", mimeType: "image/png", buffer: PNG });
  const avatar = page.getByRole("img", { name: "Your avatar" });
  await expect(avatar).toBeVisible();
  await expect.poll(() => avatar.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);

  await page.reload();
  await expect(page.getByLabel("Display name")).toHaveValue("مصطفى Azzam");
  await expect(page.getByRole("img", { name: "Your avatar" })).toBeVisible();

  const axe = await new AxeBuilder({ page }).include("main").analyze();
  expect(axe.violations.filter((v) => ["serious", "critical"].includes(v.impact ?? ""))).toEqual(
    [],
  );

  await page.getByRole("button", { name: "Remove avatar" }).click();
  await expect(page.getByRole("img", { name: "No avatar" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("img", { name: "No avatar" })).toBeVisible();
});

test("US6 delete account: needs DELETE typed, signs out, and the account can't be used", async ({
  page,
}, info) => {
  const email = await newAccount(page, "goodbye", info.project.name);
  await page.goto("/app/profile");

  // Cancel changes nothing.
  await page.getByRole("button", { name: "Delete account" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Delete your account?" });
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  const confirm = dialog.getByRole("button", { name: "Delete account" });
  await expect(confirm).toBeDisabled();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/\/app\/profile$/);

  // Typed exactly: deleted, signed out, and told so.
  await page.getByRole("button", { name: "Delete account" }).click();
  await dialog.getByLabel("Type DELETE to confirm").fill("delete");
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel("Type DELETE to confirm").fill("DELETE");
  await confirm.click();
  await expect(page).toHaveURL(/\/login\?error=account_deleted$/);
  await expect(page.getByText(/This account has been deleted/)).toBeVisible();

  // Signing in again (before the job removes the identity) gets nowhere: the API refuses the
  // account and the app signs out again.
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/login\?error=account_deleted$/);
  await page.goto("/app");
  await expect(page).toHaveURL(/\/login/);
});

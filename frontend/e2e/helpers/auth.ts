import { expect, type Page } from "@playwright/test";

import { waitForAuthLink } from "./mailpit";

export const PASSWORD = "password123";

export async function signIn(page: Page, email: string, password = PASSWORD) {
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

/** Sign up a fresh account and follow the confirmation email; ends signed in on `/app`. */
export async function signUpAndVerify(page: Page, email: string) {
  await page.goto("/signup");
  const since = new Date(Date.now() - 1000);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/auth\/verify\?email=/);
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();

  // Same browser context: the PKCE verifier cookie set at sign-up is present.
  await page.goto(await waitForAuthLink(email, since));
  await expect(page).toHaveURL(/\/app$/);
}

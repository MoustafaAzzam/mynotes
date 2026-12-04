/**
 * T042 — US1 journeys against the full local stack (Supabase + Mailpit, API, Next.js):
 * quickstart.md §4 rows "US1 Access" and "US1 Reset"; spec US1 scenarios 1–8.
 * Google OAuth needs a real Google account, so only the button and its redirect start are
 * checked here; the code exchange is covered by tests/auth/callback.test.ts (research R21).
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

import { uniqueEmail, waitForAuthLink } from "./helpers/mailpit";

const PASSWORD = "password123";

/** The form's own alert. Next.js also renders an always-present `role="alert"` route announcer. */
function formAlert(page: Page) {
  return page.locator("form").getByRole("alert");
}

async function signIn(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

async function signUpAndVerify(page: Page, email: string) {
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

async function signOut(page: Page) {
  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/);
}

test("US1 access: sign up, verify, sign in, survive reload, sign out", async ({ page }, info) => {
  const email = uniqueEmail("access", info.project.name);
  await signUpAndVerify(page, email);
  await expect(page.getByText(email)).toBeVisible();

  await signOut(page);
  await signIn(page, email, PASSWORD);
  await expect(page).toHaveURL(/\/app$/);

  await page.reload();
  await expect(page).toHaveURL(/\/app$/);
  await expect(page.getByText(email)).toBeVisible();

  await signOut(page);
  await page.goto("/app");
  await expect(page).toHaveURL(/\/login\?next=%2Fapp$/);
});

test("wrong password shows a generic error", async ({ page }, info) => {
  const email = uniqueEmail("wrong", info.project.name);
  await signUpAndVerify(page, email);
  await signOut(page);

  await signIn(page, email, "not-the-password");
  await expect(formAlert(page)).toHaveText(/Incorrect email or password/);
  await signIn(page, "nobody-here@test.local", "not-the-password");
  await expect(formAlert(page)).toHaveText(/Incorrect email or password/);
  await expect(page).toHaveURL(/\/login/);
});

test("US1 reset: forgot password, set a new one, old one stops working", async ({ page }, info) => {
  const email = uniqueEmail("reset", info.project.name);
  await signUpAndVerify(page, email);
  await signOut(page);

  await page.getByRole("link", { name: "Forgot password?" }).click();
  await expect(page).toHaveURL(/\/auth\/forgot-password/);
  const since = new Date(Date.now() - 1000);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByRole("status")).toContainText("If an account exists");

  await page.goto(await waitForAuthLink(email, since));
  await expect(page).toHaveURL(/\/auth\/reset-password/);
  await page.getByLabel("New password", { exact: true }).fill("newpassword456");
  await page.getByLabel("Confirm new password", { exact: true }).fill("newpassword456");
  await page.getByRole("button", { name: "Update password" }).click();
  await expect(page).toHaveURL(/\/app$/);

  await signOut(page);
  await signIn(page, email, PASSWORD);
  await expect(formAlert(page)).toHaveText(/Incorrect email or password/);
  await signIn(page, email, "newpassword456");
  await expect(page).toHaveURL(/\/app$/);
});

test("a normal session can't use the reset-password page", async ({ page }, info) => {
  const email = uniqueEmail("noreset", info.project.name);
  await signUpAndVerify(page, email);
  await signOut(page);
  await signIn(page, email, PASSWORD);
  await expect(page).toHaveURL(/\/app$/);

  await page.goto("/auth/reset-password");
  await expect(page.getByRole("heading", { name: "This reset link has expired" })).toBeVisible();
  await expect(page.getByLabel("New password", { exact: true })).toHaveCount(0);
});

test("an expired reset link leads to requesting a new one", async ({ page }) => {
  await page.goto("/auth/callback?code=not-a-real-code&next=%2Fauth%2Freset-password");
  await expect(page).toHaveURL(/\/auth\/forgot-password\?error=link_invalid/);
  await expect(formAlert(page)).toHaveText(/reset link didn.t work.*same browser/i);
  await expect(page.getByRole("button", { name: "Send reset link" })).toBeVisible();
});

test("an invalid email link explains itself and offers a new one", async ({ page }) => {
  await page.goto("/auth/callback?code=not-a-real-code");
  await expect(page).toHaveURL(/\/auth\/verify\?error=link_invalid/);
  await expect(
    page.getByRole("heading", { name: /link is invalid or has expired/i }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Resend confirmation email" })).toBeVisible();
});

test("anonymous visitors are sent to sign in, keeping where they were going", async ({ page }) => {
  await page.goto("/app");
  await expect(page).toHaveURL(/\/login\?next=%2Fapp$/);
  await page.goto("/");
  await expect(page).toHaveURL(/\/login/);
});

test("Google sign-in is offered and starts at the auth server", async ({ page }) => {
  await page.goto("/login");
  const google = page.getByRole("button", { name: "Continue with Google" });
  await expect(google).toBeVisible();
  if (!process.env.E2E_GOOGLE) {
    // Without Google credentials the local auth server rejects the provider; only check the
    // request goes to Supabase's authorize endpoint for Google.
    const request = page.waitForRequest((r) => r.url().includes("/auth/v1/authorize"));
    await google.click();
    const url = new URL((await request).url());
    expect(url.searchParams.get("provider")).toBe("google");
    expect(url.searchParams.get("redirect_to")).toContain("/auth/callback?next=%2Fapp&via=google");
  }
});

test("auth pages have no detectable accessibility violations", async ({ page }) => {
  for (const path of ["/login", "/signup", "/auth/forgot-password", "/auth/verify"]) {
    await page.goto(path);
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
    expect(results.violations, path).toEqual([]);
  }
});

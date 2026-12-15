/** Shared steps for the notes journeys (US2, US3). */
import { expect, type Page } from "@playwright/test";

import { signUpAndVerify } from "./auth";
import { uniqueEmail } from "./mailpit";

export function badge(page: Page) {
  return page.locator("[data-status]");
}

export function content(page: Page) {
  return page.getByRole("textbox", { name: "Note content" });
}

export async function newAccount(page: Page, prefix: string, project: string): Promise<string> {
  const email = uniqueEmail(prefix, project);
  await signUpAndVerify(page, email);
  return email;
}

/** Create a note through the UI; returns its id. */
export async function createNote(page: Page, title: string, body: string): Promise<string> {
  await page.goto("/app/notes/new");
  await page.getByPlaceholder("Title").fill(title);
  await content(page).click();
  await page.keyboard.type(body);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(badge(page)).toHaveText(/Saved/);
  await expect(page).toHaveURL(/\/app\/notes\/[0-9a-f-]{36}$/);
  return page.url().split("/").pop()!;
}

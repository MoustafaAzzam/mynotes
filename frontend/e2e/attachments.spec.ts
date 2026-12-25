/**
 * T113 — US5 journey against the full local stack: quickstart.md §4 rows "US5 Attach" and
 * "US5 Arabic filename"; ui-states #12–#14. The inline image renders again after a reload
 * (fresh signed URL), the PDF downloads under its Arabic name, a renamed executable and an
 * oversized file are refused, and another user cannot get a download URL.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

import { badge, content, newAccount } from "./helpers/notes";

test.slow();

// A real 1×1 PNG, so the browser can decode and show it.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n");
const EXE = Buffer.concat([Buffer.from("MZ"), Buffer.alloc(200)]);
const ARABIC = "تقرير.pdf";

async function attach(page: Page, name: string, mimeType: string, buffer: Buffer) {
  await page.getByTestId("attachment-input").setInputFiles({ name, mimeType, buffer });
}

function files(page: Page) {
  return page.getByRole("list", { name: "Attachments" });
}

async function expectImageShown(page: Page) {
  const img = content(page).getByRole("img", { name: "photo.png" });
  await expect(img).toBeVisible();
  await expect
    .poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth))
    .toBe(1);
}

test("US5 attach: upload, save, reload, download; refusals; other users get 404", async ({
  page,
  browser,
}, info) => {
  await newAccount(page, "attach", info.project.name);
  await page.goto("/app/notes/new");
  await page.getByPlaceholder("Title").fill("Trip receipts");
  await content(page).click();
  await page.keyboard.type("Scans below");

  await attach(page, "photo.png", "image/png", PNG);
  await attach(page, ARABIC, "application/pdf", PDF);
  // Uploads go through the API to Storage: allow for a slow machine.
  await expect(files(page).getByText("Pending save")).toHaveCount(2, { timeout: 20_000 });
  await expect(files(page).getByText(ARABIC)).toBeVisible();
  await expectImageShown(page);

  // Refusals: a renamed executable reaches the API (415); an 11 MB file is stopped first.
  await attach(page, "cat.png", "image/png", EXE);
  await expect(files(page).getByRole("alert")).toHaveText("File type not allowed");
  await attach(page, "huge.pdf", "application/pdf", Buffer.alloc(11 * 1024 * 1024, 1));
  await expect(files(page).getByRole("alert").nth(1)).toHaveText("Larger than 10 MB");
  await files(page).getByRole("button", { name: "Remove cat.png" }).click();
  await files(page).getByRole("button", { name: "Remove huge.pdf" }).click();

  const axe = await new AxeBuilder({ page }).include('section[aria-label="Files"]').analyze();
  expect(axe.violations).toEqual([]);

  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(badge(page)).toHaveText(/Saved/);
  await expect(page).toHaveURL(/\/app\/notes\/[0-9a-f-]{36}$/);
  await expect(files(page).getByText("Pending save")).toHaveCount(0);

  // After a reload the image is shown again through a new signed URL.
  await page.reload();
  await expectImageShown(page);
  await expect(files(page).getByText(ARABIC)).toBeVisible();

  // The PDF downloads under its original (Arabic) name.
  const downloading = page.waitForEvent("download");
  await files(page)
    .getByRole("button", { name: `Download ${ARABIC}` })
    .click();
  expect((await downloading).suggestedFilename()).toBe(ARABIC);

  // Find the PDF's id through the owner's own API call, then try it as another user.
  const signed = page.waitForResponse((r) =>
    /\/attachments\/[0-9a-f-]{36}\/download/.test(r.url()),
  );
  await files(page)
    .getByRole("button", { name: `Download ${ARABIC}` })
    .click();
  const ownerCall = await signed;
  expect(ownerCall.status()).toBe(200);
  const downloadUrl = ownerCall.url();

  const other = await browser.newContext();
  const intruder = await other.newPage();
  await newAccount(intruder, "intruder", info.project.name);
  const authorized = intruder.waitForRequest((r) => r.url().includes("/api/v1/notes"));
  await intruder.goto("/app");
  const authorization = (await authorized).headers()["authorization"] ?? "";
  expect(authorization).toMatch(/^Bearer /);
  const res = await intruder.request.get(downloadUrl, { headers: { authorization } });
  expect(res.status()).toBe(404);
  await other.close();
});

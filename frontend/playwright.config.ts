import { defineConfig, devices } from "@playwright/test";

/**
 * Viewports and themes required by SC-008 / research R16:
 * 375 (mobile), 820 (tablet), 1440 (desktop) x light/dark.
 */
const viewports = [
  { name: "mobile", width: 375, height: 812 },
  { name: "tablet", width: 820, height: 1180 },
  { name: "desktop", width: 1440, height: 900 },
] as const;
const themes = ["light", "dark"] as const;

const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:3000";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL,
    trace: "retain-on-failure",
  },
  projects: viewports.flatMap((vp) =>
    themes.map((theme) => ({
      name: `${vp.name}-${theme}`,
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: vp.width, height: vp.height },
        colorScheme: theme,
        hasTouch: vp.name === "mobile",
        isMobile: vp.name === "mobile",
      },
    })),
  ),
});

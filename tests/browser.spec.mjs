import { test, expect } from "@playwright/test";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
test.use({
  baseURL: process.env.E2E_URL || "http://127.0.0.1:8080",
  launchOptions: { executablePath: process.env.CHROMIUM_PATH },
  viewport: { width: 1440, height: 960 },
  reducedMotion: "reduce",
});
test("merchant can sign in, navigate and review evidence on desktop and mobile", async ({
  page,
}) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => {
    if (r.status() >= 400 && !r.url().endsWith("/me"))
      errors.push(r.status() + " " + r.url());
  });
  await page.goto("/");
  await page.getByLabel("Username").fill("analyst");
  await page.getByLabel("Password", { exact: true }).fill("synthetic-demo");
  await page.getByRole("button", { name: /sign in to workspace/i }).click();
  await expect(page.locator(".nav-btn")).toHaveCount(11);
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready.then(() => true));
  if (process.env.CAPTURE)
    await page.screenshot({ path: "docs/images/overview.png" });
  await page.evaluate(require("axe-core").source);
  const scan = async () =>
    page.evaluate(async () =>
      (
        await window.axe.run(document, {
          runOnly: ["wcag2a", "wcag2aa", "wcag21aa"],
        })
      ).violations.map((v) => [
        v.id,
        v.nodes.map((n) => n.target.join(" ")).slice(0, 3),
      ]),
    );
  const issues = await scan();
  const headings = [
    "Financial Operations",
    "Reconciliation Workbench",
    "Exception Management",
    "Data Import",
    "Ledger Explorer",
    "Chart of Accounts",
    "Invoices, Payments",
    "Audit History",
    "Background Job",
    "Financial Integrity",
    "Workspace Settings",
  ];
  for (const [i, nav] of (await page.locator(".nav-btn").all()).entries()) {
    await nav.click();
    await expect(nav).toHaveAttribute("aria-current", "page");
    await expect(page.locator(".page-title")).toContainText(headings[i]);
    if (i === 1)
      await expect(
        page.locator(".split-workbench, .empty-state").first(),
      ).toBeVisible();
    await expect(page.locator(".toast-error")).toHaveCount(0);
    if (
      (await nav.innerText()).includes("Reconciliation") &&
      process.env.CAPTURE
    )
      await page.screenshot({ path: "docs/images/review.png" });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator(".nav-btn").first().click();
  await expect(page.locator(".page-title")).toContainText(headings[0]);
  await page.waitForLoadState("networkidle");
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await page
    .getByRole("button", { name: "Account options for analyst" })
    .click();
  await page.getByText("Sign out", { exact: true }).click();
  await expect(page.getByLabel("Username")).toBeVisible();
  await page.getByLabel("Username").fill("auditor");
  await page.getByLabel("Password", { exact: true }).fill("synthetic-demo");
  await page.getByRole("button", { name: /sign in to workspace/i }).click();
  await expect(page.locator(".page-title")).toContainText(headings[0]);
  await expect(
    page.getByRole("button", { name: "Run Reconciliation" }),
  ).toHaveCount(0);
  await page.locator(".nav-btn").nth(1).click();
  await expect(page.locator(".page-title")).toContainText(headings[1]);
  await expect(
    page.getByRole("button", { name: /approve|reject proposal|run engine/i }),
  ).toHaveCount(0);
  expect(errors).toEqual([]);
  expect(issues).toEqual([]);
});

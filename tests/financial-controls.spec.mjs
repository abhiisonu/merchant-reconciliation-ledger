import { expect, test } from "@playwright/test";

test.use({
  baseURL: process.env.E2E_URL || "http://127.0.0.1:8080",
  launchOptions: { executablePath: process.env.CHROMIUM_PATH },
  viewport: { width: 1440, height: 960 },
});

const documentRow = { id: "p", externalId: "Payment", businessDate: "2026-12-01", reference: "ORDER", amountPaise: "100", status: "open" };
const pageOf = items => ({ items, hasMore: false, nextCursor: null });

test.beforeEach(async ({ page }) => {
  const fixtures = {
    me: { login: "tester", role: "analyst", tenant: "fixture" },
    "login-options": { demo: false },
    dashboard: { stats: {} },
    payments: pageOf([{ ...documentRow, unallocatedPaise: "100" }]),
    invoices: pageOf([
      { ...documentRow, id: "future", externalId: "Future", remainingPaise: "100", businessDate: "2026-12-02" },
      { ...documentRow, id: "eligible", externalId: "Eligible", remainingPaise: "100" },
    ]),
    "reconciliation/proposals": ["one", "two"].map(id => ({
      id, key: id, title: id, runId: "sample", ...(id === "one" ? {} : { ruleId: "RX-BOOK-PAY" }), ruleVersion: "2.0.0",
      date: "2026-12-01", explanation: id, status: "pending",
      confidence: "exact", discrepancyPaise: "0", evidence: ["payment/" + id],
      legs: [["Gateway clearing", "100"], ["Unapplied receipts", "-100"]],
    })),
    "ledger/journals": pageOf([]),
    workspace: { audit: [{ key: "book/1", outcome: "approved", detail: { title: "Example", evidence: ["invoice/A"] } }] },
  };
  await page.route("**/api/v1/**", route => {
    const path = new URL(route.request().url()).pathname.slice("/api/v1/".length);
    return route.fulfill({ json: fixtures[path] ?? [] });
  });
});

test("allocation requires a dated choice and retains a key only for retries", async ({ page }) => {
  const keys = [];
  await page.route("**/payments/allocate", route => {
    keys.push(route.request().headers()["idempotency-key"]);
    return keys.length === 1 ? route.fulfill({ status: 503, json: { message: "Try again" } }) : route.fulfill({ json: {} });
  });
  await page.goto("/?view=subledger&subtab=payments");
  const open = page.getByRole("button", { name: "Allocate", exact: true });
  const invoice = page.getByLabel("Target Invoice");
  const confirm = page.getByRole("button", { name: "Confirm Allocation" });
  await open.click();
  await expect(invoice.locator("option")).toHaveCount(2);
  await expect(invoice).toHaveValue("");
  await expect(confirm).toBeDisabled();
  await invoice.selectOption("eligible");
  await confirm.click();
  await expect(page.getByText("Try again")).toBeVisible();
  await confirm.click();
  await expect(confirm).toBeHidden();
  await open.click();
  await invoice.selectOption("eligible");
  await confirm.click();
  await expect(confirm).toBeHidden();
  expect(keys).toHaveLength(3);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
  expect(keys[2]).not.toBe(keys[0]);
});

test("an allocation refreshes cached audit history when returning to the audit screen", async ({ page }) => {
  let reads = 0;
  await page.route("**/api/v1/audit", route => {
    reads++;
    return route.fulfill({ json: reads === 1 ? [] : [{
      id: "event", key: "allocate/p", actor: "tester", outcome: "approved",
      createdAt: "2026-12-01T00:00:00Z", detail: {},
    }] });
  });
  await page.goto("/?view=audit");
  await expect(page.getByText("No audit events recorded yet.")).toBeVisible();
  await page.getByRole("button", { name: "Invoices & Payments" }).click();
  await page.getByRole("tab", { name: "Payments" }).click();
  await page.getByRole("button", { name: "Allocate", exact: true }).click();
  await page.getByLabel("Target Invoice").selectOption("eligible");
  await page.getByRole("button", { name: "Confirm Allocation" }).click();
  await expect(page.getByRole("button", { name: "Confirm Allocation" })).toBeHidden();
  await page.getByRole("button", { name: "Audit & Reversals" }).click();
  await expect(page.getByText("allocate/p", { exact: true })).toBeVisible();
});

test("proposal navigation moves keyboard focus away from the old approval", async ({ page }) => {
  await page.goto("/?view=reconciliation");
  await page.getByRole("button", { name: "Approve one" }).press("ArrowDown");
  await expect(page.locator(".split-item.active .split-item-select")).toBeFocused();
  await expect(page.locator(".split-item.active")).toContainText("two");
});

test("reversal requires a choice and adjustment requires loaded accounts", async ({ page }) => {
  await page.goto("/?view=audit");
  const events = page.getByLabel("Approved Event");
  await expect(events.locator("option")).toHaveCount(2);
  await expect(events).toHaveValue("");
  await expect(page.getByRole("button", { name: "Post Reversal" })).toBeDisabled();
  await page.goto("/?view=ledger");
  await page.getByRole("button", { name: "Post Adjustment" }).click();
  await page.getByLabel("Amount (paise)").fill("10");
  await page.getByLabel("Reason").fill("Synthetic evidence");
  await expect(page.getByRole("button", { name: "Post Balanced Journal" })).toBeDisabled();
});

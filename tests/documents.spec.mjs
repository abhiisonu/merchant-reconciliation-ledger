import { test, expect } from "@playwright/test";

test.use({
  baseURL: process.env.E2E_URL || "http://127.0.0.1:8080",
  launchOptions: { executablePath: process.env.CHROMIUM_PATH },
  viewport: { width: 1100, height: 900 },
});

test("image review marks recognized regions and sends verified values to import preview", async ({
  page,
  context,
}) => {
  test.setTimeout(60_000);
  const fixture = await context.newPage();
  const image = async (lines, style = {}, type = "png") => {
    await fixture.setContent(
      `<div id="invoice" style="display:inline-block;padding:40px;background:#fff;color:${style.color || "#222"};font:26px Arial;transform:rotate(${style.angle || 0}deg)">${lines.map((l) => `<div style="padding:7px">${l}</div>`).join("")}</div>`,
    );
    return fixture.locator("#invoice").screenshot({ type });
  };
  const crisp = await image([
    "NORTH STAR SUPPLIES",
    "Invoice NS-4021",
    "Order OR-6007",
    "Date 2026-12-07",
    "Total INR 1250.00",
  ]);
  const photo = await image(
    [
      "RIVER OFFICE STORE",
      "Invoice RV-8740",
      "Date 2026-10-18",
      "Total INR 984.50",
    ],
    { angle: 2, color: "#6b6257" },
    "jpeg",
  );
  const blank = await image(["&nbsp;", "&nbsp;"]);
  await fixture.close();
  await page.goto("/");
  await page.getByLabel("Username").fill("analyst");
  await page.getByLabel("Password", { exact: true }).fill("synthetic-demo");
  await page.getByRole("button", { name: /sign in to workspace/i }).click();
  await page
    .getByRole("button", { name: "Import CSV", exact: true })
    .first()
    .click();
  await page.getByRole("button", { name: "Review invoice image" }).click();
  const dialog = page.getByRole("dialog", { name: "Invoice image review" });
  const file = dialog.getByLabel("Invoice image", { exact: true });
  await file.setInputFiles({
    name: "blank.png",
    mimeType: "image/png",
    buffer: blank,
  });
  await expect(dialog.getByRole("alert")).toContainText(
    /no text detected|could not read/i,
  );
  await file.setInputFiles({
    name: "photographed-invoice.jpg",
    mimeType: "image/jpeg",
    buffer: photo,
  });
  await expect(
    dialog.getByRole("button", { name: "984.50", exact: true }),
  ).toBeVisible({ timeout: 15_000 });
  await file.setInputFiles({
    name: "invoice.png",
    mimeType: "image/png",
    buffer: crisp,
  });
  await dialog
    .getByRole("button", { name: "NS-4021", exact: true })
    .click({ timeout: 15_000 });
  await expect(dialog.locator(".document-source span")).toBeVisible();
  await dialog.getByLabel("Invoice ID").fill("NS-4021");
  await dialog.getByLabel("Order reference").fill("OR-6007");
  await dialog.getByLabel("Invoice date").fill("2026-12-07");
  await dialog.getByLabel("Total in INR").fill("1250.00");
  await dialog
    .getByRole("button", { name: "Use values in import draft" })
    .click();
  await expect(page.getByLabel("CSV payload")).toHaveValue(
    /invoice,NS-4021,OR-6007,2026-12-07,125000,0/,
  );
  await page.getByRole("button", { name: "Validate Preview" }).click();
  await expect(page.getByText("NS-4021", { exact: true })).toBeVisible();
});

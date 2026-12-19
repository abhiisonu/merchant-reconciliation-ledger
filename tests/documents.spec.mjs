import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { test, expect } from "@playwright/test";

const hasArchive = existsSync(new URL("../apps/api/src/documentArchive.ts", import.meta.url));

test.use({
  baseURL: process.env.E2E_URL || "http://127.0.0.1:8080",
  launchOptions: { executablePath: process.env.CHROMIUM_PATH },
  viewport: { width: 1100, height: 900 },
});

async function openDocumentReview(page) {
  await page.goto("/");
  await page.getByLabel("Username").fill("analyst");
  await page.getByLabel("Password", { exact: true }).fill("synthetic-demo");
  await page.getByRole("button", { name: /sign in to workspace/i }).click();
  await page
    .getByRole("navigation").getByRole("button", { name: "Import data", exact: true })
    .first()
    .click();
  await page.getByRole("button", { name: "Review invoice documents" }).click();
  return page.getByRole("dialog", { name: "Invoice document review" });
}

async function fillInvoice(dialog, id, reference, date, total) {
  await dialog.getByLabel("Invoice ID").fill(id);
  await dialog.getByLabel("Order reference").fill(reference);
  await dialog.getByLabel("Invoice date").fill(date);
  await dialog.getByLabel("Total in INR").fill(total);
}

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
  const dialog = await openDocumentReview(page);
  const file = dialog.getByLabel("Invoice documents", { exact: true });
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
  const preserve = dialog.getByRole("button", {name: "Preserve original in workspace"});
  if (hasArchive) {
    await preserve.click();
  await expect(dialog.getByRole("status").filter({hasText:/Original (already )?preserved/})).toBeVisible();
  } else {
    await expect(preserve).toHaveCount(0);
  }
  await fillInvoice(dialog, "NS-4021", "OR-6007", "2026-12-07", "1250.00");
  await dialog
    .getByRole("button", { name: "Use values in import draft" })
    .click();
  await expect(page.getByLabel("CSV payload")).toHaveValue(
    /invoice,NS-4021,OR-6007,2026-12-07,125000,0/,
  );
  await page.getByRole("button", { name: "Validate Preview" }).click();
  await expect(page.getByText("NS-4021", { exact: true })).toBeVisible();
  if (!hasArchive) {
    await expect(page.getByRole("button", {name: "Document archive"})).toHaveCount(0);
    return;
  }
  await page.locator("main").getByRole("button",{name:"Document archive",exact:true}).first().click();
  const archive=page.getByRole("dialog",{name:"Document archive"});
  const digest = createHash("sha256").update(crisp).digest("hex");
  await archive.getByLabel("Find a document").fill(digest);
  const saved = archive.locator(".hairline-row").filter({hasText: digest.slice(0,16)});
  await expect(saved).toHaveCount(1);
  const href=await saved.getByRole("link",{name:"Download"}).getAttribute("href");
  const response=await page.request.get(href);
  expect(response.ok()).toBeTruthy();
  expect(response.headers()["content-disposition"]).toContain("attachment");
  expect(await response.body()).toEqual(crisp);
  await expect(saved.getByRole("button",{name:"Remove",exact:true})).toHaveCount(0);
  await expect(saved.getByRole("button", { name: "Extract text" })).toHaveCount(0);
});

test("mixed batch reviews PDF pages and image regions, isolates failures, and exports verified rows", async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  const fixture = await context.newPage();
  await fixture.setContent(
    '<div id="invoice" style="display:inline-block;padding:36px;background:white;font:28px Arial"><div>CEDAR OFFICE SUPPLY</div><div>Invoice CD-4280</div><div>Total INR 745.20</div></div>',
  );
  const image = await fixture.locator("#invoice").screenshot();
  await fixture.setContent(`
    <style>body{font:28px Arial} section{break-after:page;padding:50px} section:last-of-type{break-after:auto}</style>
    <section><p>INVOICE COVER PAGE</p></section>
    <section><img alt="" src="data:image/png;base64,${image.toString("base64")}"></section>
  `);
  const pdf = await fixture.pdf({ format: "A4" });
  await fixture.setContent(`
    <style>p { break-after: page; } p:last-child { break-after: auto; }</style>
    <p>One</p><p>Two</p><p>Three</p><p>Four</p><p>Five</p>
  `);
  const oversized = await fixture.pdf({ format: "A4" });
  await fixture.close();

  const dialog = await openDocumentReview(page);
  const capabilities = await page.request.get("/api/v1/documents/capabilities");
  expect(capabilities.ok()).toBeTruthy();
  const { pdfReview } = await capabilities.json();
  const documents = dialog.getByLabel("Invoice documents", {exact:true});
  if (pdfReview === undefined) {
    // The image-only API must reject PDFs locally and still process the next image.
    await expect(documents).toHaveAttribute("accept", "image/png,image/jpeg");
    await documents.setInputFiles([
      {name: "invoice.pdf", mimeType: "application/pdf", buffer: pdf},
      {name: "photo.png", mimeType: "image/png", buffer: image},
    ]);
    await expect(dialog.getByRole("alert")).toContainText("PNG or JPEG images only");
    await dialog.getByRole("combobox", {name:"Document", exact:true}).selectOption("1");
    await expect(dialog.getByRole("button", {name:"745.20",exact:true})).toBeVisible({ timeout: 15000 });
    return;
  }
  expect(pdfReview).toBe(true);
  await documents.setInputFiles([
    {
      name: "damaged.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.4\ninvalid"),
    },
    { name: "invoice.pdf", mimeType: "application/pdf", buffer: pdf },
    { name: "photo.png", mimeType: "image/png", buffer: image },
    { name: "five-pages.pdf", mimeType: "application/pdf", buffer: oversized },
  ]);
  await expect(dialog.getByRole("status")).toContainText(
    "4 of 4 documents processed · 2 failed",
    { timeout: 45_000 },
  );
  await expect(dialog.getByRole("alert")).toContainText(
    "Could not read this PDF",
  );
  const documentPicker = dialog.getByRole("combobox", {
    name: "Document",
    exact: true,
  });
  await documentPicker.selectOption("3", { timeout: 5_000 });
  await expect(dialog.getByRole("alert")).toContainText("up to 4 pages");
  await documentPicker.selectOption("1");
  await expect(
    dialog.getByRole("button", { name: "COVER", exact: true }),
  ).toBeVisible();
  await dialog
    .getByRole("combobox", { name: "Page", exact: true })
    .selectOption("1", { timeout: 5_000 });
  const preview = dialog.getByRole("img", { name: "Invoice preview, page 2" });
  await expect(preview).toBeVisible();
  await expect
    .poll(() => preview.evaluate((img) => img.naturalWidth))
    .toBeGreaterThan(0);
  await dialog
    .getByRole("button", { name: "CD-4280", exact: true })
    .click({ timeout: 5_000 });
  await expect(dialog.locator(".document-source span")).toBeVisible();
  await fillInvoice(dialog, "CD-4280", "OR-4280", "2026-12-07", "745.20");
  await documentPicker.selectOption("2");
  await expect(dialog.getByLabel("Invoice ID")).toHaveValue("");
  await fillInvoice(dialog, "CD-4281", "OR-4281", "2026-12-08", "984.50");
  await documentPicker.selectOption("1");
  await expect(dialog.getByLabel("Invoice ID")).toHaveValue("CD-4280");
  await expect(dialog.getByText("2 of 2 ready to export")).toBeVisible();
  await dialog
    .getByRole("button", { name: "Use values in import draft" })
    .click();
  const payload = page.getByLabel("CSV payload");
  await expect(payload).toHaveValue(
    "kind,id,reference,date,amount_paise,fee_paise\n" +
      "invoice,CD-4280,OR-4280,2026-12-07,74520,0\n" +
      "invoice,CD-4281,OR-4281,2026-12-08,98450,0",
  );
  await page.getByRole("button", { name: "Validate Preview" }).click();
  await expect(page.getByText("CD-4280", { exact: true })).toBeVisible();
  await expect(page.getByText("CD-4281", { exact: true })).toBeVisible();
});

test("administrator reviews worker-extracted text from an archived original", async ({ page, context }) => {
  test.setTimeout(90_000);
  const fixture = await context.newPage();
  await fixture.setContent(
    `<div id="invoice" style="display:inline-block;padding:40px;background:white;color:black;font:32px Arial">NORTH STAR SUPPLIES<br>Invoice NS-4021<br>Total INR 1250.00<br>Batch ${Date.now()}</div>`,
  );
  const bytes = await fixture.locator("#invoice").screenshot();
  await fixture.close();
  const digest = createHash("sha256").update(bytes).digest("hex");
  await page.goto("/?view=import");
  await page.getByLabel("Username").fill("admin");
  await page.getByLabel("Password", { exact: true }).fill("synthetic-demo");
  await page.getByRole("button", { name: /sign in to workspace/i }).click();
  const open = page.locator("main").getByRole("button", { name: "Document archive", exact: true });
  await expect(open).toBeVisible();
  const upload = await page.request.post(`/api/v1/documents/archive/${digest}?filename=north-star.png`, {
    data: bytes,
    headers: { "Content-Type": "image/png", "X-RupeeTrace-Client": "local" },
  });
  expect(upload.ok()).toBeTruthy();
  expect((await upload.json()).outcome).toBe("stored");
  await open.click();
  const archive = page.getByRole("dialog", { name: "Document archive" });
  await archive.getByLabel("Find a document").fill(digest);
  const row = archive.locator(".hairline-row").filter({ hasText: digest.slice(0, 16) });
  const queued = page.waitForResponse((response) =>
    response.url().endsWith("/documents/recognize-async") && response.request().method() === "POST",
  );
  await row.getByRole("button", { name: "Extract text" }).click();
  const response = await queued;
  expect(response.status()).toBe(202);
  const { jobId } = await response.json();
  expect(jobId).toBeTruthy();
  const result = row.getByRole("region", { name: "Extracted text" });
  await expect(result).toContainText("NS-4021", { timeout: 60_000 });
  await expect(result).toContainText("1250.00");
  await archive.getByRole("button", { name: "Close", exact: true }).click();
  await open.click();
  await archive.getByLabel("Find a document").fill(digest);
  await expect(result).toContainText("NS-4021");
  await row.getByRole("button", { name: "Remove", exact: true }).click();
  await row.getByRole("button", { name: "Confirm removal" }).click();
  await expect(row).toHaveCount(0);
  const removed = await page.request.get(`/api/v1/documents/recognize-async/${jobId}`);
  expect(removed.status()).toBe(404);
});

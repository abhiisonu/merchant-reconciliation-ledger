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
  await expect(
    page.getByRole("region", { name: "Bank reconciliation" }),
  ).toBeVisible();
  // The end-to-end API walkthrough seeds this fixture before browser verification.
  if (await page.getByRole("button", { name: /NEFT-HDFC-UNMATCHED/ }).count()) {
    await page.getByRole("button", { name: /NEFT-HDFC-UNMATCHED/ }).click();
    const credit = page.getByRole("dialog", { name: "Bank credit details" });
    await expect(credit.getByText(/No eligible booked payout/i)).toBeVisible();
    await credit.getByRole("button", { name: "Close bank details" }).click();
  }
  const headings = [
    "Financial overview",
    "Reconciliation",
    "Exceptions",
    "Import data",
    "Ledger and trial balance",
    "Chart of accounts",
    "Invoices and payments",
    "Audit history",
    "Background jobs",
    "Integrity checks",
    "Workspace settings",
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
  await page.getByRole("button", { name: "Open navigation" }).click();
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
    page.getByRole("button", { name: "Run reconciliation" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Open navigation" }).click();
  await page.locator(".nav-btn").nth(1).click();
  await expect(page.locator(".page-title")).toContainText(headings[1]);
  await expect(
    page.getByRole("button", { name: /approve|reject proposal|run engine|run now|run in background/i }),
  ).toHaveCount(0);
  expect(errors).toEqual([]);
  await page.getByRole("button", { name: "Dry run", exact: true }).click();
  const dry = page.getByRole("dialog", { name: "Reconciliation dry run" });
  await expect(dry).toBeVisible();
  await expect(dry.getByRole("button", { name: "Run & save" })).toHaveCount(0);
  await dry.getByRole("button", { name: "Close", exact: true }).click();
  expect(issues).toEqual([]);
});

test("administrator invites an auditor and the invitee joins and signs in", async ({
  page,
}) => {
  const signIn = page.getByRole("button", { name: /sign in to workspace/i });
  await page.goto("/");
  await page.getByLabel("Username", { exact: true }).fill("admin");
  await page.getByLabel("Password", { exact: true }).fill("synthetic-demo");
  await signIn.click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByLabel("Workspace role").selectOption("auditor");
  await page
    .getByRole("button", { name: "Create invitation", exact: true })
    .click();
  const code = page.getByLabel("Auditor invitation code");
  await expect(code).toBeVisible();
  const token = await code.inputValue();
  await page.getByRole("button", { name: "Account options for admin" }).click();
  await page.getByText("Sign out", { exact: true }).click();
  await page.getByRole("button", { name: "Join with invitation" }).click();
  const join = page.getByRole("dialog", { name: "Join a workspace" });
  const login = "portfolio-aud-" + Date.now();
  const password = "synthetic-invite-browser";
  await join.getByLabel("Invitation code").fill(token);
  await join.getByLabel("New username").fill(login);
  await join.getByLabel("New password").fill(password);
  await join.getByRole("button", { name: "Join workspace" }).click();
  await expect(join).toHaveCount(0);
  await expect(page.getByLabel("Username", { exact: true })).toHaveValue(login);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await signIn.click();
  await expect(
    page.getByRole("button", { name: "Account options for " + login }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Run reconciliation", exact: true }),
  ).toHaveCount(0);
});

test("mobile navigation, settlement shortcut and safe proposal review", async ({page}) => {
  await page.setViewportSize({width: 360, height: 800});
  await page.goto("/");
  await page.getByRole("button", { name: /^analyst$/i }).click();
  await page.getByRole("button", { name: /sign in to workspace/i }).click();
  await page.getByRole("button", { name: /Bank settlements/ }).click();
  await expect(page.getByRole("tab", { name: "Bank Settlements" })).toHaveAttribute("aria-selected", "true");
  const menu = page.getByRole("button", { name: "Open navigation" });
  await menu.click();
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
  await menu.click();
  await page.getByRole("button", {name: "Reconciliation", exact: true}).click();
  await expect(page.locator(".split-list, .empty-state").first()).toBeVisible();
  if (await page.locator(".split-item-select").count()) {
    const posts = [];
    page.on("request", r => {
      if (r.url().endsWith("/proposals/review")) posts.push(r.url());
    });
    await page.locator(".split-item-select").first().click();
    await page.getByRole("button", {name:"Approve & Post",exact:true}).click();
    const confirm = page.getByRole("dialog", {name:"Confirm proposal decision"});
    await expect(confirm.getByRole("button", {name:"Confirm posting"})).toBeVisible();
    await confirm.getByRole("button", {name:"Cancel"}).click();
    await expect(confirm).toHaveCount(0);
    expect(posts).toEqual([]);
  }
});

test("a one-paise journal difference blocks approval even for an exact match", async ({ page }) => {
  await page.route("**/reconciliation/proposals?status=pending", route =>
    route.fulfill({ json: [{
      id: "fixture", runId: "run", key: "fixture-credit", ruleId: "SETTLE",
      ruleVersion: "1", title: "Check settlement", explanation: "Synthetic preview",
      status: "pending", date: "2026-12-02", confidence: "exact",
      discrepancyPaise: "0", evidence: ["payment/P-1", "bank/B-1"],
      legs: [["Bank", "10000"], ["Clearing", "-9999"]],
    }] })
  );
  await page.goto("/");
  await page.getByRole("button", { name: /^analyst$/i }).click();
  await page.getByRole("button", { name: /sign in to workspace/i }).click();
  await page.getByRole("navigation").getByRole("button", {name:"Reconciliation",exact:true}).click();
  await expect(page.getByRole("alert")).toContainText("Approval unavailable");
  await expect(page.getByRole("button",{name:"Approve fixture-credit"})).toBeDisabled();
  await expect(page.getByRole("button",{name:"Approve & Post"})).toBeDisabled();
  await expect(page.locator("tfoot td")).toHaveText(["₹100.00", "₹99.99"]);
});

test("Petrol and OLED persist independently of device appearance", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/?view=settings");
  await page.getByLabel("Username").fill("auditor");
  await page.getByLabel("Password", { exact: true }).fill("synthetic-demo");
  await page.getByRole("button", { name: /sign in to workspace/i }).click();
  const picker = page.getByRole("group", { name: "Theme preference" });
  const choose = (name) => picker.getByRole("button", { name, exact: true });
  const root = page.locator("html");
  await expect(picker.getByRole("button")).toHaveCount(2);
  await expect(choose("Petrol")).toHaveAttribute("aria-pressed", "true");
  await choose("OLED").click();
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(0, 0, 0)");
  await expect(page.locator("#sec-workspace")).toHaveCSS("background-color", "rgb(0, 0, 0)");
  await page.reload();
  await expect(choose("OLED")).toHaveAttribute("aria-pressed", "true");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(root).toHaveAttribute("data-theme", "oled");
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#000000");
  await choose("Petrol").click();
  await page.reload();
  await expect(choose("Petrol")).toHaveAttribute("aria-pressed", "true");
  await expect(root).toHaveAttribute("data-theme", "petrol");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(246, 247, 244)");
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#162624");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(root).toHaveAttribute("data-theme", "petrol");
  const toggle = page.getByRole("button", { name: "Toggle theme" });
  await toggle.click();
  await expect(root).toHaveAttribute("data-theme", "oled");
  await toggle.click();
  await expect(root).toHaveAttribute("data-theme", "petrol");
  await page.setViewportSize({ width: 360, height: 800 });
  await expect(page.getByRole("region", { name: "Change password" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Set up authenticator" })).toBeVisible();
  for (const name of ["OLED", "Petrol"]) {
    await choose(name).click();
    await expect(root).toHaveAttribute("data-theme", name.toLowerCase());
    expect(await root.evaluate((el) => el.scrollWidth)).toBeLessThanOrEqual(360);
  }
});

test("signing out clears the other open workspace tab", async ({ page, context }) => {
  await page.goto("/");
  await page.getByLabel("Username").fill("analyst");
  await page.getByLabel("Password", { exact: true }).fill("synthetic-demo");
  await page.getByRole("button", { name: /sign in to workspace/i }).click();
  await expect(page.locator(".statement")).toBeVisible();
  const other = await context.newPage();
  await other.goto("/?view=settings");
  await expect(other.locator("#sec-workspace")).toBeVisible();
  await page.getByRole("button", { name: "Account options for analyst" }).click();
  await page.getByText("Sign out", { exact: true }).click();
  await expect(page.getByLabel("Username")).toBeVisible();
  await expect(other.getByLabel("Username")).toBeVisible();
  await expect(other.locator("#sec-workspace")).toHaveCount(0);
  await other.close();
});


test("imports actual-format gateway API JSON and bank CSV through the preview", async ({page}) => {
  await page.goto("/");
  await page.getByLabel("Username").fill("analyst");
  await page.getByLabel("Password", { exact: true }).fill("synthetic-demo");
  await page.getByRole("button", { name: /sign in to workspace/i }).click();
  await page.locator(".nav-btn").filter({hasText:/Import/i}).click();
  const token = Date.now().toString(36) + Math.random().toString(36).slice(2,8);
  const utr = "BANK"+token.toUpperCase();
  const gateway = JSON.stringify({entity:"collection",count:1,items:[{
    entity_id:"PAY"+token,type:"payment",order_id:"ORD"+token,settlement_id:"SET"+token,
    settlement_utr:utr,currency:"INR",created_at:1796083200,settled_at:1796169600,
    amount:100000,fee:2360,tax:360,credit:97640,debit:0,settled:true,on_hold:false,
  }]});
  const bank = "Date,Narration,Chq./Ref.No.,Withdrawal Amt.,Deposit Amt.\n03/12/2026,UTR "+utr+","+utr+",0,976.40";
  for (const [name, mimeType, content, rows] of [
    ["gateway.json","application/json",gateway,2],
    ["bank.csv","text/csv",bank,1],
  ]) {
    await page.locator('input[type="file"]').setInputFiles({name,mimeType,buffer:Buffer.from(content)});
    const convert = page.getByRole("button",{name:"Convert to canonical CSV"});
    await expect(convert).toBeEnabled();
    await convert.click();
    const previewResponse = page.waitForResponse(r=>r.url().endsWith("/api/v1/imports/preview") && r.request().method()==="POST");
    await page.getByRole("button",{name:"Validate Preview"}).click();
    expect((await (await previewResponse).json()).validCount).toBe(rows);
    const importResponse = page.waitForResponse(r=>r.url().endsWith("/api/v1/imports") && r.request().method()==="POST");
    await page.getByRole("button",{name:"Commit Import & Reconcile"}).click();
    expect((await (await importResponse).json()).inserted).toBe(rows);
    await expect(page.getByText(/Batch .* saved/)).toBeVisible();
  }
});


test("Razorpay collection is disabled in the demo and the merchant controls handle gateway state", async ({page}) => {
  await page.goto("/");
  await page.getByLabel("Username").fill("admin");
  await page.getByLabel("Password", {exact:true}).fill("synthetic-demo");
  await page.getByRole("button", {name:/sign in to workspace/i}).click();
  await expect(page.locator(".nav-btn")).toHaveCount(11);
  await page.locator(".nav-btn").nth(6).click();
  await page.getByRole("tab",{name:"Payments",exact:true}).click();
  await page.getByRole("button",{name:"Razorpay collection"}).click();
  let modal=page.getByRole("dialog",{name:"Razorpay payment collection"});
  await expect(modal.getByText(/collection is disabled/)).toBeVisible();
  await modal.getByRole("button",{name:"Close",exact:true}).click();
  // Exercise the UI against the API contract without buying or refunding a real payment.
  let links=[],refunds=[],bankRows=[],disputeRows=[],adjustmentRows=[],holdRows=[{id:"disp_Hold",external_id:"pay_Test",held:"500",lost:"0",fee:"0",booked_on:"2026-12-22"}];
  await page.route("**/api/v1/razorpay/**",async route=>{
    const path=new URL(route.request().url()).pathname;
    const method=route.request().method();
    if(path.endsWith("/finance/status"))return route.fulfill({json:{enabled:true,bankEnabled:true,canManage:true}});
    if(path.endsWith("/sync-status"))return route.fulfill({json:{enabled:true,jobs:[{job:"bank",last_success:"2026-12-22T10:00:00Z",failures:0}]}});
    if(path.endsWith("/webhook-status"))return route.fulfill({json:{pending:2,retrying:1,oldestPending:null,lastProcessed:null}});
    if(path.endsWith("/holds"))return route.fulfill({json:holdRows});
    if(path.endsWith("/holds/disp_Hold/loss")){holdRows[0]={...holdRows[0],held:"0",lost:"500"};return route.fulfill({json:{journalId:"703"}});}

    if(path.endsWith("/bank/transactions"))return route.fulfill({json:bankRows});
    if(path.endsWith("/bank/sync")){
      bankRows=[{id:"txn_Test",reference:"BANK123456",date:"2026-12-22",credit:"7800",debit:"0"}];
      return route.fulfill({json:{inserted:1,credits:1,received:1}});
    }
    if(path.endsWith("/offsets/preview")){
      const input=route.request().postDataJSON();
      if(input.settlementId==="setl_Adjustment")return route.fulfill({json:{group:{utr:"ADJUST0001",date:"2026-12-22",payments:[],returns:[],recoveries:[],adjustments:[{id:"adj_Unclassified",amount:500,description:"Provider rebate"}]},banks:[{id:"txn_Adjustment",amount:"500",date:"2026-12-22"}]}});
      if(input.settlementId)return route.fulfill({json:{group:{utr:"RECOVERY001",date:"2026-12-22",payments:[],returns:[],recoveries:[{id:"adj_Test",disputeId:"disp_Test",credit:1000}]},banks:[{id:"txn_Recovery",amount:"1000",date:"2026-12-22"}]}});
      return route.fulfill({json:{group:{utr:"BANK123456",date:"2026-12-22",payments:[{id:"pay_Test",gross:10000,fee:200}],returns:[{id:"rfnd_Test",paymentId:"pay_Test",kind:"refund",principal:2000,fee:0}]},banks:[{id:"txn_Test",amount:"7800",date:"2026-12-22"}]}});
    }
    if(path.endsWith("/offsets/post")){
      const input=route.request().postDataJSON();
      if(input.settlementId==="setl_Adjustment"){
        expect(input.confirmAdjustments).toBe(true);
        adjustmentRows=[{id:"adj_Unclassified",amount:"500",description:"Provider rebate",paymentReference:null,date:"2026-12-22",journalId:"700",utr:"ADJUST0001",account:null,reason:null,actor:null,reviewedOn:null,reviewJournalId:null}];
      }
      return route.fulfill({json:{id:"batch-test",journalId:"1"}});
    }
    if(path.endsWith("/adjustments")&&method==="GET")return route.fulfill({json:{items:adjustmentRows,accounts:[{name:"Revenue",code:"4100",type:"revenue"}]}});
    if(path.endsWith("/adjustments/adj_Unclassified/review")){
      const input=route.request().postDataJSON();
      adjustmentRows[0]={...adjustmentRows[0],account:input.account,reason:input.reason,reviewedOn:input.date,reviewJournalId:"701"};
      return route.fulfill({json:{journalId:"701"}});
    }
    if(path.endsWith("/disputes")&&method==="GET")return route.fulfill({json:disputeRows});
    if(path.endsWith("/disputes/sync")){
      disputeRows=[{id:"disp_Test",payment_id:"pay_Test",amount:"1000",status:"open",phase:"chargeback",respond_by:String(Math.floor(Date.now()/1000)+86400),deducted:"0",fee:"0",reason:"fraud",balance_sufficient:true}];
      return route.fulfill({json:{received:1}});
    }
    if(path.endsWith("/disputes/disp_Test/evidence"))return route.fulfill({json:{id:"doc_Test",purpose:"dispute_evidence"}});
    if(path.endsWith("/disputes/disp_Test/respond")){
      disputeRows[0]={...disputeRows[0],status:"under_review"};return route.fulfill({json:disputeRows[0]});
    }
    if(path.endsWith("/status"))return route.fulfill({json:{enabled:true,mode:"test",canManage:true}});
    if(path.endsWith("/links")&&method==="GET")return route.fulfill({json:{links,refunds}});
    if(path.endsWith("/links")&&method==="POST"){
      const input=route.request().postDataJSON();
      links=[{id:input.id,amount:String(input.amountPaise),description:input.description,provider_id:"plink_Test",url:"https://rzp.io/rzp/test",status:"created",payment_id:null,payment_reference:null}];
      return route.fulfill({json:links[0]});
    }
    if(path.endsWith("/sync")){
      links[0]={...links[0],status:"paid",payment_id:"pay_Test",payment_reference:"order_Test"};
      return route.fulfill({json:links[0]});
    }
    if(path.endsWith("/refunds")){
      const input=route.request().postDataJSON();
      refunds=[{id:input.id,link_id:links[0].id,amount:String(input.amountPaise),provider_id:"rfnd_Test",status:"pending"}];
      return route.fulfill({json:refunds[0]});
    }
    return route.fulfill({status:404,json:{message:"Unexpected test route"}});
  });
  // A new browser document clears React Query's cached disabled status.
  await page.reload();
  await page.locator(".nav-btn").nth(6).click();
  await page.getByRole("tab",{name:"Payments",exact:true}).click();
  await page.getByRole("button",{name:"Razorpay collection"}).click();
  modal=page.getByRole("dialog",{name:"Razorpay payment collection"});
  await expect(modal.getByText("Test payments",{exact:true})).toBeVisible();
  await modal.getByLabel("Amount (INR)",{exact:true}).fill("100.00");
  await modal.getByLabel("Description",{exact:true}).fill("Merchant invoice");
  await modal.getByRole("button",{name:"Create link"}).click();
  await expect(modal.getByRole("link",{name:"Open checkout"})).toHaveAttribute("href","https://rzp.io/rzp/test");
  await modal.getByRole("button",{name:"Sync status"}).click();
  await expect(modal.getByText(/pay_Test/)).toBeVisible();
  await modal.getByRole("button",{name:"Request refund"}).click();
  await modal.getByLabel("Refund amount (INR)").fill("20.00");
  await modal.getByRole("button",{name:"Confirm refund"}).click();
  await expect(modal.getByText(/rfnd_Test/)).toBeVisible();
  await modal.getByRole("button",{name:"Bank sync, offsets and disputes"}).click();
  await expect(modal.getByText("Webhook inbox · 2 pending · 1 retrying")).toBeVisible();
  await modal.getByRole("button",{name:"Sync bank"}).click();
  await expect(modal.getByText(/BANK123456/).first()).toBeVisible();
  await modal.getByLabel("Settlement date",{exact:true}).first().fill("2026-12-22");
  await modal.getByLabel("Transfer UTR").fill("BANK123456");
  await modal.getByRole("button",{name:"Preview mixed settlement"}).click();
  await modal.getByLabel("Independent bank credit").selectOption("txn_Test");
  page.once("dialog",dialog=>dialog.accept());
  await modal.getByRole("button",{name:"Post mixed settlement"}).click();
  await expect(modal.getByLabel("Independent bank credit")).toHaveCount(0);
  await modal.getByLabel("Transfer UTR").fill("RECOVERY001");
  await modal.getByLabel("Settlement ID (if UTR is missing from report)").fill("setl_Recovery");
  await modal.getByRole("button",{name:"Preview mixed settlement"}).click();
  await expect(modal.getByText(/1 recovery credit/)).toBeVisible();
  await modal.getByLabel("Independent bank credit").selectOption("txn_Recovery");
  page.once("dialog",dialog=>dialog.accept());
  await modal.getByRole("button",{name:"Post mixed settlement"}).click();
  await expect(modal.getByLabel("Independent bank credit")).toHaveCount(0);
  await modal.getByLabel("Transfer UTR").fill("ADJUST0001");
  await modal.getByLabel("Settlement ID (if UTR is missing from report)").fill("setl_Adjustment");
  await modal.getByRole("button",{name:"Preview mixed settlement"}).click();
  await modal.getByLabel("Independent bank credit").selectOption("txn_Adjustment");
  await expect(modal.getByRole("button",{name:"Post mixed settlement"})).toBeDisabled();
  await modal.getByRole("checkbox",{name:/Post the identified cash movement/}).check();
  page.once("dialog",dialog=>dialog.accept());
  await modal.getByRole("button",{name:"Post mixed settlement"}).click();
  await modal.getByRole("button",{name:"Review adjustment"}).click();
  await modal.getByRole("combobox",{name:/Target ledger account/}).selectOption("Revenue");
  await modal.getByLabel("Classification reason",{exact:true}).fill("Verified provider rebate");
  page.once("dialog",dialog=>dialog.accept());
  await modal.getByRole("button",{name:"Post classification"}).click();
  await expect(modal.getByText("Classified",{exact:true})).toBeVisible();
  page.once("dialog",dialog=>dialog.accept());
  await modal.getByRole("button",{name:"Resolve confirmed loss"}).click();
  await expect(modal.getByText(/disp_Hold.*Held.*0\.00.*Lost.*5\.00/)).toBeVisible();
  await modal.getByRole("button",{name:"Sync disputes"}).click();
  await modal.getByRole("button",{name:"Respond to dispute"}).click();
  await modal.getByRole("textbox",{name:"Explanation",exact:true}).fill("Proof of delivery");
  await modal.locator('input[type="file"]').setInputFiles({name:"proof.pdf",mimeType:"application/pdf",buffer:Buffer.from("%PDF-1.4")});
  await modal.getByRole("button",{name:"Upload evidence"}).click();
  await expect(modal.getByText("1 evidence document(s) uploaded")).toBeVisible();
  await modal.getByRole("button",{name:"Submit contest"}).click();
  await expect(modal.getByText("under_review",{exact:true})).toBeVisible();
  await modal.getByRole("button",{name:"Close",exact:true}).click();
  let fxInvoices=[],fxSettlements=[];
  await page.route("**/api/v1/fx**",async route=>{
    const path=new URL(route.request().url()).pathname,method=route.request().method();
    if(path.endsWith("/fx")&&method==="GET")return route.fulfill({json:{canManage:true,invoices:fxInvoices,settlements:fxSettlements,banks:[{id:"fx_bank",reference:"FXREF1",amount:"84000",date:"2026-12-22"}]}});
    if(path.endsWith("/fx/invoices")){
      const input=route.request().postDataJSON();fxInvoices=[{id:input.id,reference:input.reference,currency:input.currency,foreignMinor:input.foreignMinor,functionalPaise:"83000",remaining:input.foreignMinor,date:"2026-12-22",quoteSource:input.quoteSource}];return route.fulfill({json:{journalId:"801"}});
    }
    if(path.endsWith("/settlements")){
      const input=route.request().postDataJSON();fxInvoices[0]={...fxInvoices[0],remaining:"0"};fxSettlements=[{id:input.id,invoiceId:fxInvoices[0].id,bankId:input.bankId,foreignMinor:input.foreignMinor,bankPaise:"84000",carryingPaise:"83000",feePaise:input.feePaise,date:"2026-12-22",journalId:"802"}];return route.fulfill({json:{journalId:"802"}});
    }
    return route.fulfill({status:404,json:{message:"unexpected FX route"}});
  });
  await page.getByRole("button",{name:"Foreign currency ledger"}).click();
  const fx=page.getByRole("dialog",{name:"Foreign currency ledger"});
  await fx.getByLabel("Reference",{exact:true}).fill("USD-DEMO");
  await fx.getByLabel("Foreign minor units",{exact:true}).fill("1000");
  await fx.getByLabel("Quote numerator (INR paise)").fill("83");
  await fx.getByLabel("Quote evidence/reference").fill("Independent quote");
  await fx.getByLabel("Booking date").fill("2026-12-22");
  await fx.getByRole("button",{name:"Post invoice"}).click();
  await fx.getByRole("button",{name:"Record FX settlement"}).click();
  await fx.getByLabel("Bank credit").selectOption("fx_bank");
  await fx.getByLabel("Conversion statement reference").fill("Confirmed FX credit");
  await fx.getByRole("button",{name:"Post settlement"}).click();
  await expect(fx.getByText(/FX difference/)).toBeVisible();
});

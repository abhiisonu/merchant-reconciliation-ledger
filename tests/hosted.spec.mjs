import { test, expect } from "@playwright/test";

test.use({
  baseURL: process.env.PUBLIC_DEMO_URL || "http://localhost:8100",
  launchOptions:{executablePath:process.env.CHROMIUM_PATH},
  viewport:{width:1440,height:960},
});
test("recruiter opens a fresh guest workspace and imports the sample",async({page,browser})=>{
  await page.goto("/");
  await expect(page.getByRole("button",{name:"Explore live demo"})).toBeVisible();
  await page.getByRole("button",{name:"Explore live demo"}).click();
  await expect(page.locator(".nav-btn")).toHaveCount(11);
  const first=await page.request.get("/api/v1/me");
  const user=await first.json();
  expect(user.role).toBe("analyst");
  expect(user.login).toMatch(/^guest-/);
  const sample=page.getByRole("button",{name:/load sample.*reconcile/i});
  await expect(sample).toBeVisible();
  await sample.click();
  await expect.poll(async()=> (await (await page.request.get("/api/v1/dashboard")).json()).stats.evidence_count).toBe("12");
  const context=await browser.newContext();
  try{
    const other=await context.newPage();
    await other.goto(page.url());
    await other.getByRole("button",{name:"Explore live demo"}).click();
    await expect(other.locator(".nav-btn")).toHaveCount(11);
    const second=await (await other.request.get("/api/v1/me")).json();
    expect(second.tenant).not.toBe(user.tenant);
    expect((await (await other.request.get("/api/v1/dashboard")).json()).stats.evidence_count).toBe("0");
  }finally{await context.close()}
});

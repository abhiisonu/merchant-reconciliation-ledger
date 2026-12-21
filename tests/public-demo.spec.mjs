import { test, expect } from "@playwright/test";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
let server;
let url = process.env.PUBLIC_DEMO_URL;
test.use({launchOptions:{executablePath:process.env.CHROMIUM_PATH}});
test.beforeAll(async () => {
  if (url) return;
  server = createServer((req,res) => {
    const path = req.url === "/" ? "demo/index.html" : req.url === "/demo.js" ? "demo/demo.js"
      : req.url === "/sample.csv" ? "fixtures/indian-merchant-worked.csv"
      : /^\/engine\/[a-zA-Z]+\.js$/.test(req.url ?? "") ? "packages/domain/dist/"+req.url.split("/").pop() : null;
    if (!path) {res.writeHead(404).end();return}
    res.setHeader("Content-Type",path.endsWith(".js")?"text/javascript":path.endsWith(".csv")?"text/plain":"text/html");
    res.end(readFileSync(new URL(path,root)));
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  url = "http://127.0.0.1:"+server.address().port;
});
test.afterAll(async () => {
  if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
});
test("public demo runs actual engine and balances the reviewed entries",async({page})=>{
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.goto(url);
  await expect(page.locator("#status")).toContainText("12 evidence rows");
  const approvals=page.locator("#proposals button");
  await expect(approvals.first()).toBeVisible();
  let count=0;
  while(await approvals.count() && count<25) {await approvals.first().click();count++;}
  expect(count).toBe(12);
  await expect(page.locator("#balance-status")).toContainText("net 0 paise");
  await expect(page.locator("#exceptions")).toContainText("NEFT-HDFC-UNMATCHED");
  await page.locator("#reset").click();
  await expect(page.locator("#balance-status")).toContainText("0 simulated");
  await page.locator("#evidence").fill("invalid");
  await expect(approvals).toHaveCount(0);
  await expect(page.locator("#balances")).toBeEmpty();
  await page.locator("#run").click();
  await expect(page.locator("#status")).toContainText("Invalid");
  await page.locator("#reset").click();
  await expect(approvals.first()).toBeVisible();
  expect(errors).toEqual([]);
});

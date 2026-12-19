import { chromium } from "@playwright/test";

const BASE = process.env.E2E_URL || "http://127.0.0.1:8080";
const CHROMIUM_PATH =
  process.env.CHROMIUM_PATH ||
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";

const CORPUS = [
  {
    name: "clean-digital-gst",
    mime: "image/png",
    lang: "eng",
    lines: [
      "NORTH STAR SUPPLIES PVT LTD",
      "GSTIN 29ABCDE1234F1Z5",
      "Invoice INV-9001",
      "Order ORD-5101",
      "Date 2026-12-10",
      "Total INR 12450.00",
    ],
    expected: ["INV-9001", "ORD-5101", "2026-12-10", "12450", "29ABCDE1234F1Z5"],
    style: "background:#ffffff;color:#111111;font:28px Arial;",
  },
  {
    name: "skewed-mobile-receipt-3.5deg",
    mime: "image/png",
    lang: "eng",
    lines: [
      "KAVERI TRADERS",
      "GSTIN 27AABCU9603R1ZM",
      "Invoice INV-9002",
      "Order ORD-5102",
      "Date 2026-12-11",
      "Total INR 8900.50",
    ],
    expected: ["INV-9002", "ORD-5102", "2026-12-11", "8900", "27AABCU9603R1ZM"],
    style: "background:#f6f7f9;color:#18181b;font:28px Arial;transform:rotate(3.5deg);",
  },
  {
    name: "low-contrast-dim-photo",
    mime: "image/png",
    lang: "eng",
    lines: [
      "DECCAN LOGISTICS",
      "GSTIN 29ABCDE1234F1Z5",
      "Invoice INV-9003",
      "Order ORD-5103",
      "Date 2026-12-12",
      "Total INR 4320.00",
    ],
    expected: ["INV-9003", "ORD-5103", "2026-12-12", "4320", "29ABCDE1234F1Z5"],
    style: "background:#c4c9d0;color:#525866;font:28px Arial;",
  },
  {
    name: "noisy-compressed-jpeg",
    mime: "image/jpeg",
    quality: 42,
    lang: "eng",
    lines: [
      "MALABAR WHOLESALE",
      "GSTIN 27AABCU9603R1ZM",
      "Invoice INV-9004",
      "Order ORD-5104",
      "Date 2026-12-13",
      "Total INR 6750.00",
    ],
    expected: ["INV-9004", "ORD-5104", "2026-12-13", "6750", "27AABCU9603R1ZM"],
    style: "background:#f2f0ea;color:#2c2f36;font:28px Arial;filter:blur(0.5px);",
  },
  {
    name: "bilingual-hindi-english",
    mime: "image/png",
    lang: "eng+hin",
    lines: [
      "भारत सप्लायर्स / BHARAT SUPPLIES",
      "GSTIN 29ABCDE1234F1Z5",
      "बिल संख्या / Invoice INV-9005",
      "Reference ORD-5105",
      "दिनांक / Date 2026-12-14",
      "कुल राशि / Total INR 15200.00",
    ],
    expected: ["INV-9005", "ORD-5105", "2026-12-14", "15200", "29ABCDE1234F1Z5"],
    style: "background:#ffffff;color:#111111;font:26px Arial;",
  },
  {
    name: "degraded-blur-skew-dim-photo",
    mime: "image/jpeg",
    quality: 35,
    lang: "eng",
    lines: [
      "SAHYADRI RETAIL LLP",
      "GSTIN 27AABCU9603R1ZM",
      "Invoice INV-9006",
      "Order ORD-5106",
      "Date 2026-12-15",
      "Total INR 3480.00",
    ],
    expected: ["INV-9006", "ORD-5106", "2026-12-15", "3480", "27AABCU9603R1ZM"],
    style: "background:#9aa1ac;color:#2f3540;font:28px Arial;filter:blur(1.1px);transform:rotate(4.2deg);",
  },
];

const login = await fetch(`${BASE}/api/v1/login`, {
  method: "POST",
  headers: { "content-type": "application/json", "x-rupeetrace-client": "local" },
  body: JSON.stringify({ login: "analyst", password: "synthetic-demo" }),
});
if (!login.ok) throw new Error(`Login failed: ${login.status}`);
const cookie = login.headers.get("set-cookie").split(";")[0];

const browser = await chromium.launch({ executablePath: CHROMIUM_PATH });
const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });

const results = [];
let matchedFields = 0;
let totalFields = 0;

for (const item of CORPUS) {
  await page.setContent(
    `<div style="padding:70px;background:#fff"><div id="doc" style="display:inline-block;padding:42px;${item.style}">${item.lines
      .map((l) => `<div style="padding:7px">${l}</div>`)
      .join("")}</div></div>`,
  );
  const type = item.mime === "image/jpeg" ? "jpeg" : "png";
  const buffer = await page.locator("#doc").screenshot({
    type,
    ...(item.quality ? { quality: item.quality } : {}),
  });

  const t0 = performance.now();
  const res = await fetch(`${BASE}/api/v1/documents/recognize`, {
    method: "POST",
    headers: {
      cookie,
      "x-rupeetrace-client": "local",
      "content-type": item.mime,
      "x-ocr-lang": item.lang,
    },
    body: buffer,
  });
  const ms = Math.round(performance.now() - t0);
  if (!res.ok) {
    results.push({ name: item.name, status: res.status, ms, matched: 0, total: item.expected.length });
    totalFields += item.expected.length;
    continue;
  }
  const data = await res.json();
  const text = (data.words || []).map((w) => w.text).join(" ").toUpperCase();
  const hits = item.expected.filter((tok) => text.includes(tok.toUpperCase()));
  matchedFields += hits.length;
  totalFields += item.expected.length;
  const confs = (data.words || []).map((w) => w.confidence).sort((a, b) => a - b);
  const medianConf = confs[Math.floor(confs.length / 2)] ?? 0;
  results.push({
    name: item.name,
    ms,
    preprocessed: Boolean(data.preprocessed),
    words: data.words?.length ?? 0,
    medianConf,
    matched: `${hits.length}/${item.expected.length}`,
    missing: item.expected.filter((tok) => !hits.includes(tok)),
  });
}

await browser.close();

// Adversarial OCR rejection checks
const advCases = [
  {
    name: "svg-polyglot-as-png",
    mime: "image/png",
    body: Buffer.from("<svg><script>alert(1)</script></svg>"),
  },
  {
    name: "truncated-pdf",
    mime: "application/pdf",
    body: Buffer.from("%PDF-1.7\nbroken"),
  },
];
const advResults = [];
for (const adv of advCases) {
  const res = await fetch(`${BASE}/api/v1/documents/recognize`, {
    method: "POST",
    headers: { cookie, "x-rupeetrace-client": "local", "content-type": adv.mime },
    body: adv.body,
  });
  advResults.push({ name: adv.name, status: res.status });
  if (![400, 413, 422].includes(res.status)) {
    throw new Error(`Adversarial upload ${adv.name} returned unexpected ${res.status}`);
  }
}

console.log(JSON.stringify({
  fieldRecall: `${matchedFields}/${totalFields} (${((matchedFields * 100) / totalFields).toFixed(1)}%)`,
  results,
  adversarialRejections: advResults,
}, null, 2));

if (matchedFields < Math.ceil(totalFields * 0.8)) {
  throw new Error(`OCR field recall below 80% threshold: ${matchedFields}/${totalFields}`);
}

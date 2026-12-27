// Exercises real provider write contracts through an isolated hosted Test Mode instance.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const { MERCHANT_TEST_URL, MERCHANT_TEST_LOGIN, MERCHANT_TEST_PASSWORD } =
  process.env;
if (!MERCHANT_TEST_URL || !MERCHANT_TEST_LOGIN || !MERCHANT_TEST_PASSWORD) {
  console.error(
    "Configure the dedicated HTTPS merchant Test Mode origin and test administrator credentials. No provider calls made.",
  );
  process.exit(2);
}
const origin = new URL(MERCHANT_TEST_URL).origin;
assert.equal(new URL(origin).protocol, "https:");
const paidLink = process.env.RAZORPAY_VERIFY_LINK_ID;
const bankDate = process.env.MERCHANT_TEST_BANK_DATE;
if (paidLink && !/^plink_[A-Za-z0-9]+$/.test(paidLink)) throw new Error("Invalid provider link ID");
if (bankDate && (!/^\d{4}-\d{2}-\d{2}$/.test(bankDate) ||
    new Date(bankDate).toISOString().slice(0, 10) !== bankDate)) {
  throw new Error("Expected an ISO bank statement date");
}
let cookie = "";
async function request(path, body) {
  const response = await fetch(`${origin}/api/v1/${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body === undefined
        ? {}
        : {
            "Content-Type": "application/json",
            "X-RupeeTrace-Client": "local",
            Origin: origin,
          }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(60000),
  });
  assert.equal(
    response.status,
    200,
    `${path} returned HTTP ${response.status}`,
  );
  const session = response.headers.get("set-cookie");
  if (session) cookie = session.split(";")[0];
  return response.json();
}

async function verifyBankSync(date) {
  const window = { from: date, to: date };
  const first = await request("razorpay/bank/sync", window);
  assert.ok(Number.isSafeInteger(first.received) && first.received > 0, "No bank movements for the selected date");
  assert.ok(first.inserted >= 0 && first.inserted <= first.received);
  const replay = await request("razorpay/bank/sync", window);
  assert.equal(replay.received, first.received);
  assert.equal(replay.inserted, 0);
  assert.equal(replay.credits, 0);
  const rows = await request("razorpay/bank/transactions");
  const matches = rows.filter(row => row.date === date);
  assert.ok(matches.length > 0, "Selected date is outside the recent bank transaction list");
  assert.equal(new Set(matches.map(row => row.id)).size, matches.length);
  assert.ok(matches.every(row => (BigInt(row.credit) > 0n) !== (BigInt(row.debit) > 0n)));
  console.log("RazorpayX bank sync and duplicate-free replay passed.");
}

async function verifyCapture(providerId) {
  const { links } = await request("razorpay/links");
  const local = links.find(link => link.provider_id === providerId);
  assert.ok(local, "Provide a recent Test Mode link created by this workspace");
  const sync = () => request(`razorpay/links/${local.id}/sync`, {});
  const capture = await sync();
  assert.equal(capture.status, "paid");
  assert.match(capture.payment_id, /^pay_[A-Za-z0-9]+$/);
  assert.equal(capture.provider_id, providerId);
  assert.equal(capture.amount, local.amount);
  const replay = await sync();
  assert.equal(replay.payment_id, capture.payment_id);
  const persisted = (await request("razorpay/links")).links.filter(link => link.payment_id === capture.payment_id);
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].id, local.id);
  console.log("Test Mode capture, replay and persisted payment identity passed.");
}

let createdId;
let testConfirmed = false;
try {
  const options = await request("login-options");
  assert.equal(options.publicDemo, false);
  assert.equal(options.demo, false);
  await request("login", {
    login: MERCHANT_TEST_LOGIN,
    password: MERCHANT_TEST_PASSWORD,
  });
  assert.match(cookie, /^rx=[a-f0-9]{64}$/);
  const status = await request("razorpay/status");
  assert.deepEqual(status, { enabled: true, mode: "test", canManage: true });
  testConfirmed = true;
  const finance = await request("razorpay/finance/status");
  assert.equal(finance.bankEnabled, true);
  createdId = randomUUID();
  const payload = {
    id: createdId,
    amountPaise: 100,
    description: "RupeeTrace Test Mode acceptance",
  };
  const link = await request("razorpay/links", payload);
  assert.equal(link.status, "created");
  assert.equal(link.id, createdId);
  assert.match(link.provider_id, /^plink_[A-Za-z0-9]+$/);
  const replay = await request("razorpay/links", payload);
  assert.equal(replay.provider_id, link.provider_id);
  const cancelled = await request(`razorpay/links/${createdId}/cancel`, {});
  assert.equal(cancelled.status, "cancelled");
  assert.equal(
    (await request(`razorpay/links/${createdId}/sync`, {})).status,
    "cancelled",
  );
  createdId = undefined;
  await request("razorpay/webhook-status");
  await request("razorpay/disputes/sync", {});
  console.log("Test Mode link creation, replay, cancellation and dispute synchronization passed.");
  if (bankDate) await verifyBankSync(bankDate);
  if (paidLink) await verifyCapture(paidLink);
  if (!paidLink || !bankDate) {
    console.error("Partial verification. Supply a paid Test Mode link ID and a bank date with movements.");
    process.exitCode = 2;
  }
} catch {
  console.error("Merchant verification failed. Check Test Mode access, checkout status and the selected bank date.");
  process.exitCode = 1;
} finally {
  if (createdId && testConfirmed)
    await request(`razorpay/links/${createdId}/cancel`, {}).catch(() =>
      console.error(
        "Check the pending Test Mode link in the merchant dashboard.",
      ),
    );
  if (cookie) await request("logout", {}).catch(() => {});
}

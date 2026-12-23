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
  console.log(
    "Hosted Test Mode provider link creation, request replay, cancellation and state synchronization passed. Checkout capture, refunds and actual settlement evidence require a completed test payment and provider records.",
  );
} catch (error) {
  console.error(
    error instanceof Error && !error.message.includes("rx=")
      ? error.message.slice(0, 200)
      : "Merchant acceptance failed",
  );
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

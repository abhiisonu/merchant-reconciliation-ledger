// Read-only contract probe for an activated Razorpay Test Mode merchant.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  RazorpayApi,
  razorpayConfig,
  razorpayBankConfig,
  indiaDate,
} from "../apps/api/dist/razorpay.js";

const config = razorpayConfig();
const bank = razorpayBankConfig();
if (!config || config.mode !== "test" || !bank) {
  console.error(
    "Merchant verification requires activated Razorpay and RazorpayX Test Mode credentials, tenant, account identifier and webhook secret. No provider calls made.",
  );
  process.exit(2);
}

const api = new RazorpayApi(config);
const bankApi = new RazorpayApi(bank);
const now = Math.floor(Date.now() / 1000);
const from = now - 86400;
try {
  const unknownLink = await api.findLink(randomUUID());
  assert.equal(unknownLink, undefined);
  const disputes = await api.listDisputes();
  const movements = await bankApi.bankTransactions(bank.account, from, now);
  const report = await api.settlements(indiaDate(now));
  console.log(
    `Test Mode read contracts passed (disputes: ${disputes.length}, bank movements: ${movements.length}, settlement response received: ${report != null}).`,
  );
  if (process.env.RAZORPAY_VERIFY_LINK_ID) {
    const link = await api.getLink(process.env.RAZORPAY_VERIFY_LINK_ID);
    assert.equal(
      link.status,
      "paid",
      "Provide a completed Test Mode checkout link created by RupeeTrace",
    );
    assert.equal(link.amount_paid, link.amount);
    assert.equal(link.payments?.length, 1);
    const payment = await api.getPayment(link.payments[0].payment_id);
    assert.ok(["captured", "refunded"].includes(payment.status));
    assert.equal(payment.amount, link.amount);
    const refunds = await api.listRefunds(payment.id);
    console.log(
      `Test checkout evidence read successfully; ${refunds.length} associated refund records.`,
    );
  } else {
    console.log(
      "Checkout and refund evidence remain unverified; no completed Test Mode link was supplied.",
    );
  }
  console.log(
    "This probe performs GET requests only. Webhook delivery and actual settlement/bank reconciliation require independent merchant records.",
  );
} catch {
  // Do not print provider response bodies, validation details or credential URLs.
  console.error(
    "Merchant verification failed. Check activated Test Mode access, account settings and provider response compatibility.",
  );
  process.exitCode = 1;
}

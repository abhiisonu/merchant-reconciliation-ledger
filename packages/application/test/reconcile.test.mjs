import test from "node:test";
import assert from "node:assert/strict";
import { reviewProposal } from "../dist/reconcile.js";

const evidence = ["bank/B", "payout/S", "payment/P"];

function mockClient(inserted = 1, discrepancy = "0") {
  return {
    async query(sql, params) {
      if (sql.includes("FROM match_proposals")) {
        return {
          rows: [
            {
              id: "id",
              key: "settle/3",
              status: "pending",
              discrepancy_paise: discrepancy,
              evidence,
              title: "Settlement",
              business_date: "2026-12-01",
              legs: [
                ["Bank", "980"],
                ["Gateway clearing", "-1000"],
                ["Processing fees", "20"],
              ],
            },
          ],
        };
      }
      if (sql.includes("SELECT post_journal"))
        return { rows: [{ journal_id: "10" }] };
      if (sql.includes("FROM evidence")) {
        return {
          rows: [
            { external_id: "S", reference: "P", amount: "1000", fee: "20" },
          ],
        };
      }
      if (sql.includes("FROM payments"))
        return { rows: [{ external_id: "P" }] };
      if (sql.includes("INSERT INTO settlements")) {
        this.settlement = params;
        return { rowCount: inserted };
      }
      if (sql.includes("INSERT INTO decisions")) this.decided = true;
      return { rows: [{ id: "event" }] };
    },
  };
}

test("settlement approval stores the journal fee and net", async () => {
  const client = mockClient();
  await reviewProposal(client, "settle/3", "approved", evidence);
  assert.deepEqual(client.settlement.slice(4), ["1000", "20", "980", "10"]);
  assert.equal(client.decided, true);
});

test("a payout conflict aborts review before a second approval is recorded", async () => {
  const client = mockClient(0);
  await assert.rejects(
    reviewProposal(client, "settle/3", "approved", evidence),
    /already settled/,
  );
  assert.equal(client.decided, undefined);
});

test("a legacy discrepant settlement cannot be approved", async () => {
  const client = mockClient(1, "1");
  await assert.rejects(reviewProposal(client, "settle/3", "approved", evidence), /corrected source evidence/);
  assert.equal(client.settlement, undefined);
});

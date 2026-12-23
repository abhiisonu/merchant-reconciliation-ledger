import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiFetch, formatInr } from "../lib/api.js";

type FinanceStatus = {
  enabled: boolean;
  bankEnabled: boolean;
  canManage: boolean;
};
type Bank = {
  id: string;
  reference: string | null;
  date: string;
  credit: string;
  debit: string;
};
type Dispute = {
  id: string;
  payment_id: string;
  amount: string;
  status: string;
  phase: string;
  respond_by: string | null;
  deducted: string;
  fee: string;
  reason: string;
  balance_sufficient: boolean | null;
};
type AdjustmentItem = {
  id: string;
  amount: string;
  description: string;
  paymentReference: string | null;
  date: string;
  journalId: string;
  utr: string;
  account: string | null;
  reason: string | null;
  actor: string | null;
  reviewedOn: string | null;
  reviewJournalId: string | null;
};
type AdjustmentReview = {
  page?: number;
  hasMore?: boolean;
  items: AdjustmentItem[];
  accounts: { name: string; code: string; type: string }[];
};
type Preview = {
  group: {
    utr: string;
    date: string;
    payments: { id: string; gross: number; fee: number }[];
    recoveries?: { id: string; disputeId: string; credit: number }[];
    adjustments?: { id: string; amount: number; description: string }[];
    holds?: { id: string; disputeId: string; principal: number; fee: number }[];
    returns: {
      id: string;
      paymentId: string;
      kind: string;
      principal: number;
      fee: number;
    }[];
  };
  banks: { id: string; amount: string; date: string }[];
};
const today = () => new Date().toISOString().slice(0, 10);
function amountPaise(value: string) {
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(value))
    throw new Error("Enter a valid INR amount");
  const [whole, part = ""] = value.split(".");
  return Number(BigInt(whole!) * 100n + BigInt(part.padEnd(2, "0")));
}
function fileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(new Error("Could not read the file"));
    reader.readAsDataURL(file);
  });
}
export function FinancialOperations({
  onNotify,
}: {
  onNotify: (message: string, error?: boolean) => void;
}) {
  const qc = useQueryClient();
  const status = useQuery({
    queryKey: ["finance-status"],
    queryFn: () => apiFetch<FinanceStatus>("razorpay/finance/status"),
  });
  const banks = useQuery({
    queryKey: ["bank-sync"],
    queryFn: () => apiFetch<Bank[]>("razorpay/bank/transactions"),
    enabled: status.data?.enabled === true,
  });
  const disputes = useQuery({
    queryKey: ["disputes"],
    queryFn: () => apiFetch<Dispute[]>("razorpay/disputes"),
    enabled: status.data?.enabled === true,
  });
  const sync = useQuery({
    queryKey: ["gateway-sync-status"],
    queryFn: () =>
      apiFetch<{
        enabled: boolean;
        jobs: {
          job: string;
          last_success: string | null;
          failures: number;
          last_error: string | null;
        }[];
      }>("razorpay/sync-status"),
    enabled: status.data?.enabled === true,
    refetchInterval: 60000,
  });
  const webhookStatus = useQuery({
    queryKey: ["gateway-webhook-status"],
    queryFn: () =>
      apiFetch<{
        pending: number;
        retrying: number;
        deadLetter?: number;
        oldestPending: string | null;
        lastProcessed: string | null;
      }>("razorpay/webhook-status"),
    enabled: status.data?.enabled === true && status.data.canManage,
    refetchInterval: 15000,
  });
  const holds = useQuery({
    queryKey: ["dispute-holds"],
    queryFn: () =>
      apiFetch<
        {
          id: string;
          external_id: string;
          held: string;
          lost: string;
          fee: string;
          booked_on: string;
        }[]
      >("razorpay/holds"),
    enabled: status.data?.enabled === true,
  });
  const [adjustmentPage, setAdjustmentPage] = useState(1);
  const adjustments = useQuery({
    queryKey: ["gateway-adjustments", adjustmentPage],
    queryFn: () =>
      apiFetch<AdjustmentReview>("razorpay/adjustments?page=" + adjustmentPage),
    enabled: status.data?.enabled === true,
  });
  const [reviewTarget, setReviewTarget] = useState<AdjustmentItem | null>(null);
  const [reviewAccount, setReviewAccount] = useState(""),
    [reviewDate, setReviewDate] = useState(today),
    [reviewReason, setReviewReason] = useState("");
  const [acknowledgeAdjustments, setAcknowledgeAdjustments] = useState(false);
  const [from, setFrom] = useState(today),
    [to, setTo] = useState(today);
  const [settlementId, setSettlementId] = useState("");
  const [day, setDay] = useState(today),
    [utr, setUtr] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null),
    [bankId, setBankId] = useState("");
  const [selected, setSelected] = useState<Dispute | null>(null),
    [summary, setSummary] = useState(""),
    [contest, setContest] = useState("");
  const [proof, setProof] = useState("billing_proof"),
    [documents, setDocuments] = useState<string[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const mutation = useMutation({
    mutationFn: ({ path, body }: { path: string; body: unknown }) =>
      apiFetch<unknown>(path, { method: "POST", body }),
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["bank-sync"] }),
        qc.invalidateQueries({ queryKey: ["disputes"] }),
        qc.invalidateQueries({ queryKey: ["dispute-holds"] }),
        qc.invalidateQueries({ queryKey: ["gateway-adjustments"] }),
        qc.invalidateQueries({ queryKey: ["dashboard"] }),
      ]);
    },
    onError: (error: Error) => onNotify(error.message, true),
  });
  const post = (
    path: string,
    body: unknown,
    onSuccess?: (data: unknown) => void,
  ) =>
    mutation.mutate(
      { path, body },
      {
        onSuccess: (data) => {
          onSuccess?.(data);
          onNotify("Operation completed.");
        },
      },
    );
  const manage = status.data?.canManage === true;
  const net = preview
    ? preview.group.payments.reduce((n, r) => n + BigInt(r.gross - r.fee), 0n) -
      preview.group.returns.reduce(
        (n, r) => n + BigInt(r.principal + r.fee),
        0n,
      ) +
      (preview.group.recoveries ?? []).reduce(
        (n, row) => n + BigInt(row.credit),
        0n,
      ) +
      (preview.group.adjustments ?? []).reduce(
        (n, row) => n + BigInt(row.amount),
        0n,
      ) -
      (preview.group.holds ?? []).reduce(
        (n, row) => n + BigInt(row.principal + row.fee),
        0n,
      )
    : 0n;
  if (status.isPending) return <p>Loading financial operations…</p>;
  if (!status.data?.enabled)
    return <p>Merchant financial operations are unavailable.</p>;
  return (
    <div style={{ display: "grid", gap: 16, marginTop: 16 }}>
      <section className="card">
        <h3>Bank synchronization</h3>
        <p>
          Import movements from the configured RazorpayX business account.
          Credits with a bank reference enter reconciliation; debits remain
          available for review.
        </p>
        {sync.data && (
          <p>
            Automatic synchronization{" "}
            {sync.data.enabled ? "enabled" : "disabled"}
            {sync.data.jobs.map((job) => (
              <span key={job.job}>
                {" "}
                · {job.job}:{" "}
                {job.failures
                  ? "retry pending"
                  : job.last_success
                    ? "last run " +
                      new Date(job.last_success).toLocaleString("en-IN")
                    : "waiting"}
              </span>
            ))}
          </p>
        )}
        {webhookStatus.data && (
          <p>
            Webhook inbox · {webhookStatus.data.pending} pending ·{" "}
            {webhookStatus.data.retrying} retrying
            {Boolean(webhookStatus.data.deadLetter) && ` · ${webhookStatus.data.deadLetter} require review`}
            {webhookStatus.data.oldestPending &&
              ` · oldest ${new Date(webhookStatus.data.oldestPending).toLocaleString("en-IN")}`}
            {webhookStatus.data.lastProcessed &&
              ` · last processed ${new Date(webhookStatus.data.lastProcessed).toLocaleString("en-IN")}`}
          </p>
        )}
        {webhookStatus.isError && <p>Webhook inbox status unavailable.</p>}
        {!status.data.bankEnabled && (
          <p>Bank synchronization requires separate RazorpayX credentials.</p>
        )}
        {manage && status.data.bankEnabled && (
          <div
            style={{
              display: "flex",
              gap: 8,
              flexWrap: "wrap",
              alignItems: "end",
            }}
          >
            <label>
              From
              <input
                className="input"
                type="date"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
              />
            </label>
            <label>
              To
              <input
                className="input"
                type="date"
                value={to}
                onChange={(e) => setTo(e.target.value)}
              />
            </label>
            <button
              className="btn btn-primary"
              disabled={mutation.isPending || !from || !to}
              onClick={() => post("razorpay/bank/sync", { from, to })}
            >
              Sync bank
            </button>
          </div>
        )}
        {banks.isError && <p>Unable to read bank transactions.</p>}
        {banks.data?.slice(0, 20).map((row) => (
          <div className="row-between" key={row.id}>
            <span>
              {row.date} · {row.reference ?? row.id}
            </span>
            <span>
              {BigInt(row.credit) > 0
                ? "Credit " + formatInr(row.credit)
                : "Debit " + formatInr(row.debit)}
            </span>
          </div>
        ))}
      </section>
      <section className="card">
        <h3>Mixed settlement</h3>
        <p>
          Verify provider credits and refund or chargeback deductions against
          the exact independent bank credit. Posting updates the ledger in one
          transaction.
        </p>
        {manage && (
          <>
            <div
              style={{
                display: "flex",
                gap: 8,
                flexWrap: "wrap",
                alignItems: "end",
              }}
            >
              <label>
                Settlement date
                <input
                  className="input"
                  type="date"
                  value={day}
                  onChange={(e) => {
                    setDay(e.target.value);
                    setPreview(null);
                  }}
                />
              </label>
              <label>
                Transfer UTR
                <input
                  className="input"
                  value={utr}
                  onChange={(e) => {
                    setUtr(e.target.value.toUpperCase());
                    setPreview(null);
                  }}
                  maxLength={24}
                />
              </label>
              <label>
                Settlement ID (if UTR is missing from report)
                <input
                  className="input"
                  value={settlementId}
                  onChange={(e) => {
                    setSettlementId(e.target.value.trim());
                    setPreview(null);
                  }}
                  maxLength={64}
                />
              </label>
              <button
                className="btn"
                disabled={mutation.isPending || !day || !utr}
                onClick={() =>
                  post(
                    "razorpay/offsets/preview",
                    { date: day, utr, settlementId: settlementId || undefined },
                    (data) => {
                      setPreview(data as Preview);
                      setBankId("");
                      setAcknowledgeAdjustments(false);
                    },
                  )
                }
              >
                Preview mixed settlement
              </button>
            </div>
            {preview && (
              <div style={{ marginTop: 12 }}>
                <p>
                  <strong>Net bank credit {formatInr(net.toString())}</strong> ·{" "}
                  {preview.group.payments.length} payment(s),{" "}
                  {preview.group.returns.length} deduction(s),{" "}
                  {(preview.group.recoveries ?? []).length} recovery credit(s),{" "}
                  {(preview.group.adjustments ?? []).length} adjustment(s)
                </p>
                {preview.group.returns.map((row) => (
                  <p key={row.id}>
                    {row.kind} {row.id} ·{" "}
                    {formatInr(String(row.principal + row.fee))}
                  </p>
                ))}
                {(preview.group.holds ?? []).map((row) => (
                  <p key={row.id}>
                    Temporary dispute hold {row.disputeId} ·{" "}
                    {formatInr(String(row.principal + row.fee))}
                  </p>
                ))}
                {(preview.group.recoveries ?? []).map((row) => (
                  <p key={row.id}>
                    Recovery {row.disputeId} · {formatInr(String(row.credit))}
                  </p>
                ))}
                {(preview.group.adjustments ?? []).map((row) => (
                  <p key={row.id}>
                    <strong>
                      {row.amount > 0 ? "Credit" : "Debit"}{" "}
                      {formatInr(String(Math.abs(row.amount)))}
                    </strong>{" "}
                    · {row.description} · {row.id}
                  </p>
                ))}
                {!!preview.group.adjustments?.length && (
                  <label
                    className="row-between"
                    style={{ gap: 8, alignItems: "start" }}
                  >
                    <input
                      type="checkbox"
                      checked={acknowledgeAdjustments}
                      onChange={(e) =>
                        setAcknowledgeAdjustments(e.target.checked)
                      }
                    />
                    <span>
                      Post the identified cash movement and put the unclassified
                      adjustments into Gateway adjustment suspense for
                      accounting review.
                    </span>
                  </label>
                )}
                <label>
                  Independent bank credit
                  <select
                    className="input"
                    value={bankId}
                    onChange={(e) => setBankId(e.target.value)}
                  >
                    <option value="">Select matching credit</option>
                    {preview.banks.map((row) => (
                      <option
                        key={row.id}
                        value={row.id}
                        disabled={BigInt(row.amount) !== net || row.date < day}
                      >
                        {row.id} · {formatInr(row.amount)} · {row.date}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  className="btn btn-primary"
                  disabled={
                    mutation.isPending ||
                    !bankId ||
                    net <= 0n ||
                    (!preview.group.returns.length &&
                      !preview.group.recoveries?.length &&
                      !preview.group.adjustments?.length &&
                      !preview.group.holds?.length) ||
                    (!!preview.group.adjustments?.length &&
                      !acknowledgeAdjustments)
                  }
                  onClick={() => {
                    if (
                      window.confirm(
                        "Post this exact net settlement and its return journals?",
                      )
                    )
                      post(
                        "razorpay/offsets/post",
                        {
                          date: day,
                          utr,
                          bankId,
                          confirmAdjustments: acknowledgeAdjustments,
                          settlementId: settlementId || undefined,
                        },
                        () => setPreview(null),
                      );
                  }}
                >
                  Post mixed settlement
                </button>
              </div>
            )}
          </>
        )}
      </section>
      <section className="card">
        <h3>Settlement adjustment review</h3>
        <p>
          Verified unclassified adjustments are held in Gateway adjustment
          suspense until an administrator records their financial
          classification. The original settlement and journals remain unchanged.
        </p>
        {adjustments.isError && <p>Unable to load adjustment reviews.</p>}
        {adjustments.data?.items.length === 0 && (
          <p>No gateway adjustments awaiting or recorded for review.</p>
        )}
        {adjustments.data?.items.map((row) => (
          <div className="card" key={row.id} style={{ marginTop: 8 }}>
            <div className="row-between">
              <strong>
                {row.id} · {row.utr}
              </strong>
              <span className="badge">
                {row.reviewJournalId ? "Classified" : "Awaiting review"}
              </span>
            </div>
            <p>
              {row.description} · {row.date} ·{" "}
              {BigInt(row.amount) > 0n ? "Credit" : "Debit"}{" "}
              {formatInr(
                (BigInt(row.amount) > 0n
                  ? BigInt(row.amount)
                  : -BigInt(row.amount)
                ).toString(),
              )}{" "}
              · Journal #{row.journalId}
            </p>
            {row.reviewJournalId ? (
              <p>
                Classified to {row.account} · {row.reason} · {row.reviewedOn} ·
                Journal #{row.reviewJournalId}
              </p>
            ) : (
              manage && (
                <button
                  className="btn"
                  onClick={() => {
                    setReviewTarget(row);
                    setReviewAccount("");
                    setReviewDate(row.date);
                    setReviewReason("");
                  }}
                >
                  Review adjustment
                </button>
              )
            )}
          </div>
        ))}
        {(adjustmentPage > 1 || adjustments.data?.hasMore) && (
          <div className="row-between" style={{ marginTop: 8 }}>
            <button
              className="btn"
              disabled={adjustmentPage === 1}
              onClick={() => setAdjustmentPage((page) => page - 1)}
            >
              Previous adjustments
            </button>
            <span>Page {adjustmentPage}</span>
            <button
              className="btn"
              disabled={!adjustments.data?.hasMore}
              onClick={() => setAdjustmentPage((page) => page + 1)}
            >
              Next adjustments
            </button>
          </div>
        )}
        {reviewTarget && (
          <form
            className="card"
            style={{ marginTop: 8 }}
            onSubmit={(e) => {
              e.preventDefault();
              if (window.confirm("Post this accounting classification?"))
                post(
                  "razorpay/adjustments/" + reviewTarget.id + "/review",
                  {
                    account: reviewAccount,
                    date: reviewDate,
                    reason: reviewReason,
                  },
                  () => setReviewTarget(null),
                );
            }}
          >
            <h4>Classify {reviewTarget.id}</h4>
            <label>
              Target ledger account
              <select
                className="input"
                required
                value={reviewAccount}
                onChange={(e) => setReviewAccount(e.target.value)}
              >
                <option value="">Select an eligible account</option>
                {adjustments.data?.accounts.map((account) => (
                  <option key={account.name} value={account.name}>
                    {account.code} · {account.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Accounting date
              <input
                className="input"
                type="date"
                required
                min={reviewTarget.date}
                value={reviewDate}
                onChange={(e) => setReviewDate(e.target.value)}
              />
            </label>
            <label>
              Classification reason
              <textarea
                className="input"
                required
                minLength={3}
                maxLength={300}
                value={reviewReason}
                onChange={(e) => setReviewReason(e.target.value)}
              />
            </label>
            <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
              <button
                className="btn btn-primary"
                disabled={
                  mutation.isPending ||
                  !reviewAccount ||
                  reviewReason.trim().length < 3
                }
              >
                Post classification
              </button>
              <button
                className="btn"
                type="button"
                onClick={() => setReviewTarget(null)}
              >
                Cancel review
              </button>
            </div>
          </form>
        )}
      </section>
      <section className="card">
        <h3>Disputed funds</h3>
        <p>
          Verified temporary deductions reserve payment availability until the
          gateway releases funds or confirms a final loss.
        </p>
        {holds.data?.map((row) => (
          <div key={row.id} className="row-between">
            <span>
              {row.id} · {row.external_id} · Held {formatInr(row.held)} · Lost{" "}
              {formatInr(row.lost)}
            </span>
            {manage && BigInt(row.held) > 0n && (
              <button
                className="btn"
                onClick={() => {
                  if (
                    window.confirm(
                      "Resolve held funds as a confirmed provider loss?",
                    )
                  )
                    post("razorpay/holds/" + row.id + "/loss", {
                      date: today(),
                      confirm: row.id,
                    });
                }}
              >
                Resolve confirmed loss
              </button>
            )}
          </div>
        ))}
      </section>
      <section className="card">
        <div className="row-between">
          <h3>Payment disputes</h3>
          {manage && (
            <button
              className="btn"
              disabled={mutation.isPending}
              onClick={() => post("razorpay/disputes/sync", {})}
            >
              Sync disputes
            </button>
          )}
        </div>
        {disputes.isError && <p>Unable to load disputes.</p>}
        {disputes.data?.length === 0 && <p>No synchronized disputes.</p>}
        {disputes.data?.map((row) => (
          <div key={row.id} className="card" style={{ marginTop: 8 }}>
            <div className="row-between">
              <strong>
                {row.id} · {formatInr(row.amount)}
              </strong>
              <span className="badge">{row.status}</span>
            </div>
            <p>
              {row.payment_id} · {row.phase} · {row.reason} · Deducted{" "}
              {formatInr(row.deducted)} · Fee {formatInr(row.fee)}
            </p>
            {row.respond_by && (
              <p>
                Respond by{" "}
                {new Date(Number(row.respond_by) * 1000).toLocaleString(
                  "en-IN",
                  { timeZone: "Asia/Kolkata" },
                )}{" "}
                IST
              </p>
            )}
            {row.balance_sufficient === false && (
              <p role="alert">Gateway balance is insufficient.</p>
            )}
            {manage &&
              ["open", "action_required"].includes(row.status) &&
              Number(row.respond_by) > Date.now() / 1000 && (
                <button
                  className="btn"
                  onClick={() => {
                    setSelected(row);
                    setContest((Number(row.amount) / 100).toFixed(2));
                    setSummary("");
                    setDocuments([]);
                    setFile(null);
                  }}
                >
                  Respond to dispute
                </button>
              )}
          </div>
        ))}
        {selected && (
          <div className="card" style={{ marginTop: 12 }}>
            <h4>Respond to {selected.id}</h4>
            <label>
              Contest amount (INR)
              <input
                className="input"
                inputMode="decimal"
                value={contest}
                onChange={(e) => setContest(e.target.value)}
              />
            </label>
            <label>
              Explanation
              <textarea
                className="input"
                maxLength={1000}
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
              />
            </label>
            <label>
              Evidence type
              <select
                className="input"
                value={proof}
                onChange={(e) => setProof(e.target.value)}
              >
                <option value="billing_proof">Billing proof</option>
                <option value="shipping_proof">Shipping proof</option>
                <option value="explanation_letter">Explanation letter</option>
                <option value="term_and_conditions">
                  Terms and conditions
                </option>
              </select>
            </label>
            <label>
              Evidence file (PDF, PNG or JPEG; up to 1 MB)
              <input
                type="file"
                accept="application/pdf,image/png,image/jpeg"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            </label>
            <button
              className="btn"
              disabled={mutation.isPending || !file || documents.length >= 10}
              onClick={async () => {
                if (!file) return;
                try {
                  if (file.size > 1_000_000)
                    throw new Error("Evidence file exceeds 1 MB");
                  const base64 = await fileBase64(file);
                  post(
                    "razorpay/disputes/" + selected.id + "/evidence",
                    {
                      name: file.name.replace(/[^A-Za-z0-9._-]/g, "_"),
                      mime: file.type,
                      base64,
                    },
                    (data) => {
                      setDocuments((items) => [
                        ...items,
                        (data as { id: string }).id,
                      ]);
                      setFile(null);
                    },
                  );
                } catch (error) {
                  onNotify((error as Error).message, true);
                }
              }}
            >
              Upload evidence
            </button>
            {documents.length > 0 && (
              <p>{documents.length} evidence document(s) uploaded</p>
            )}
            <div
              style={{
                display: "flex",
                gap: 8,
                flexWrap: "wrap",
                marginTop: 8,
              }}
            >
              {(["draft", "submit"] as const).map((action) => (
                <button
                  key={action}
                  className={action === "submit" ? "btn btn-primary" : "btn"}
                  disabled={mutation.isPending || !documents.length}
                  onClick={() => {
                    try {
                      post(
                        "razorpay/disputes/" + selected.id + "/respond",
                        {
                          action,
                          amount: amountPaise(contest),
                          summary,
                          proofType: proof,
                          documents,
                        },
                        () => {
                          if (action === "submit") setSelected(null);
                        },
                      );
                    } catch (error) {
                      onNotify((error as Error).message, true);
                    }
                  }}
                >
                  {action === "draft" ? "Save draft" : "Submit contest"}
                </button>
              ))}
              <button
                className="btn"
                disabled={mutation.isPending}
                onClick={() => {
                  if (
                    window.confirm(
                      "Accept this dispute? The decision is irreversible.",
                    )
                  )
                    post(
                      "razorpay/disputes/" + selected.id + "/respond",
                      { action: "accept", confirm: selected.id },
                      () => setSelected(null),
                    );
                }}
              >
                Accept loss
              </button>
              <button className="btn" onClick={() => setSelected(null)}>
                Close response
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

import { parseInrPaise, todayInIndia } from "../lib/merchant.js";
import { useApiQuery } from "../lib/useApiQuery.js";
import { SelectField, TextAreaField, TextField } from "./Fields.js";
import { useState } from "react";
import { useGatewayAction } from "../lib/useGatewayAction.js";
import { formatInr } from "../lib/api.js";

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
function settlementNet(group: Preview["group"]) {
  let net = 0n;
  for (const row of group.payments) net += BigInt(row.gross) - BigInt(row.fee);
  for (const row of group.recoveries ?? []) net += BigInt(row.credit);
  for (const row of group.adjustments ?? []) net += BigInt(row.amount);
  for (const row of [...group.returns, ...(group.holds ?? [])]) {
    net -= BigInt(row.principal) + BigInt(row.fee);
  }
  return net;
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
  const status = useApiQuery<FinanceStatus>(["finance-status"], "razorpay/finance/status");
  const enabled = status.data?.enabled === true;
  const banks = useApiQuery<Bank[]>(["bank-sync"], "razorpay/bank/transactions", {
    enabled,
  });
  const disputes = useApiQuery<Dispute[]>(["disputes"], "razorpay/disputes", {
    enabled,
  });
  const sync = useApiQuery<{
    enabled: boolean;
    jobs: {
      job: string;
      last_success: string | null;
      failures: number;
      last_error: string | null;
    }[];
  }>(["gateway-sync-status"], "razorpay/sync-status", {
    enabled,
    refetchInterval: 60000,
  });
  const webhookStatus = useApiQuery<{
    pending: number;
    retrying: number;
    deadLetter?: number;
    oldestPending: string | null;
    lastProcessed: string | null;
  }>(["gateway-webhook-status"], "razorpay/webhook-status", {
    enabled: enabled && status.data?.canManage,
    refetchInterval: 15000,
  });
  const holds = useApiQuery<
    {
      id: string;
      external_id: string;
      held: string;
      lost: string;
      fee: string;
      booked_on: string;
    }[]
  >(["dispute-holds"], "razorpay/holds", { enabled });
  const [adjustmentPage, setAdjustmentPage] = useState(1);
  const adjustments = useApiQuery<AdjustmentReview>(
    ["gateway-adjustments", adjustmentPage],
    "razorpay/adjustments?page=" + adjustmentPage,
    { enabled },
  );
  const [reviewTarget, setReviewTarget] = useState<AdjustmentItem | null>(null);
  const [review, setReview] = useState({ account: "", reason: "" });
  const [acknowledgeAdjustments, setAcknowledgeAdjustments] = useState(false);
  const [range, setRange] = useState(() => {
    const date = todayInIndia();
    return { from: date, to: date };
  });
  const [source, setSource] = useState(() => ({ date: todayInIndia(), utr: "", settlementId: "" }));
  const { date: day, utr, settlementId } = source;
  const [preview, setPreview] = useState<Preview | null>(null);
  const [bankId, setBankId] = useState("");
  const [selected, setSelected] = useState<Dispute | null>(null);
  const [proof, setProof] = useState("billing_proof");
  const [documents, setDocuments] = useState<string[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const { post, pending } = useGatewayAction(onNotify,
    ["bank-sync", "disputes", "dispute-holds", "gateway-adjustments"],
    "Operation completed.",
  );
  const manage = status.data?.canManage === true;
  function changeSource(patch: Partial<typeof source>) {
    setSource({ ...source, ...patch });
    setPreview(null);
  }

  const settlement = { date: day, utr, settlementId: settlementId || undefined };
  const group = preview?.group;
  const net = group ? settlementNet(group) : 0n;
  const hasOffsets = group && [group.returns, group.recoveries, group.adjustments, group.holds]
    .some(rows => rows?.length);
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
          <div className="form-row">
            <TextField label="From" type="date" value={range.from} onValueChange={from => setRange({ ...range, from })} />
            <TextField label="To" type="date" value={range.to} onValueChange={to => setRange({ ...range, to })} />
            <button
              className="btn btn-primary"
              disabled={pending || !range.from || !range.to}
              onClick={() => post("razorpay/bank/sync", range)}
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
            <div className="form-row">
              <TextField
                label="Settlement date" disabled={pending}
                type="date"
                value={day}
                onValueChange={date => changeSource({ date })}
              />
              <TextField
                label="Transfer UTR" disabled={pending}
                value={utr}
                onValueChange={value => changeSource({ utr: value.toUpperCase() })}
                maxLength={24}
              />
              <TextField
                label="Settlement ID (if UTR is missing from report)" disabled={pending}
                value={settlementId}
                onValueChange={value => changeSource({ settlementId: value.trim() })}
                maxLength={64}
              />
              <button
                className="btn"
                disabled={pending || !day || !utr}
                onClick={() =>
                  post(
                    "razorpay/offsets/preview",
                    settlement,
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
            {preview && group && (
              <div style={{ marginTop: 12 }}>
                <p>
                  <strong>Net bank credit {formatInr(net.toString())}</strong> ·{" "}
                  {group.payments.length} payment(s),{" "}
                  {group.returns.length} deduction(s),{" "}
                  {(group.recoveries ?? []).length} recovery credit(s),{" "}
                  {(group.adjustments ?? []).length} adjustment(s)
                </p>
                {group.returns.map((row) => (
                  <p key={row.id}>
                    {row.kind} {row.id} ·{" "}
                    {formatInr(String(row.principal + row.fee))}
                  </p>
                ))}
                {(group.holds ?? []).map((row) => (
                  <p key={row.id}>
                    Temporary dispute hold {row.disputeId} ·{" "}
                    {formatInr(String(row.principal + row.fee))}
                  </p>
                ))}
                {(group.recoveries ?? []).map((row) => (
                  <p key={row.id}>
                    Recovery {row.disputeId} · {formatInr(String(row.credit))}
                  </p>
                ))}
                {(group.adjustments ?? []).map((row) => (
                  <p key={row.id}>
                    <strong>
                      {row.amount > 0 ? "Credit" : "Debit"}{" "}
                      {formatInr(String(Math.abs(row.amount)))}
                    </strong>{" "}
                    · {row.description} · {row.id}
                  </p>
                ))}
                {!!group.adjustments?.length && (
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
                <SelectField
                  label="Independent bank credit"
                  className="input"
                  value={bankId}
                  onValueChange={setBankId}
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
                </SelectField>
                <button
                  className="btn btn-primary"
                  disabled={
                    pending ||
                    !bankId ||
                    net <= 0n ||
                    !hasOffsets ||
                    (!!group.adjustments?.length &&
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
                          ...settlement,
                          bankId,
                          confirmAdjustments: acknowledgeAdjustments,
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
                    setReview({ account: "", reason: "" });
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
            key={reviewTarget.id}
            style={{ marginTop: 8 }}
            onSubmit={(e) => {
              e.preventDefault();
              if (window.confirm("Post this accounting classification?"))
                post(
                  "razorpay/adjustments/" + reviewTarget.id + "/review",
                  {
                    ...review,
                    date: new FormData(e.currentTarget).get("date"),
                  },
                  () => setReviewTarget(null),
                );
            }}
          >
            <h4>Classify {reviewTarget.id}</h4>
            <SelectField
              label="Target ledger account"
              className="input"
              required
              value={review.account}
              onValueChange={account => setReview({ ...review, account })}
            >
              <option value="">Select an eligible account</option>
              {adjustments.data?.accounts.map((account) => (
                <option key={account.name} value={account.name}>
                  {account.code} · {account.name}
                </option>
              ))}
            </SelectField>
            <TextField
              label="Accounting date"
              type="date"
              required
              min={reviewTarget.date}
              name="date" defaultValue={reviewTarget.date}
            />
            <TextAreaField
              label="Classification reason"
              required
              minLength={3}
              maxLength={300}
              value={review.reason}
              onValueChange={reason => setReview({ ...review, reason })}
            />
            <div className="row-gap" style={{ marginTop: 8 }}>
              <button
                className="btn btn-primary"
                disabled={
                  pending ||
                  !review.account ||
                  review.reason.trim().length < 3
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
                      date: todayInIndia(),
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
              disabled={pending}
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
          <form className="card" key={selected.id} style={{ marginTop: 12 }} onSubmit={e => e.preventDefault()}>
            <h4>Respond to {selected.id}</h4>
            <TextField
              label="Contest amount (INR)"
              inputMode="decimal"
              name="contest" defaultValue={(Number(selected.amount) / 100).toFixed(2)}
            />
            <TextAreaField label="Explanation" maxLength={1000} name="summary" />
            <SelectField label="Evidence type" className="input" value={proof} onValueChange={setProof}>
              <option value="billing_proof">Billing proof</option>
              <option value="shipping_proof">Shipping proof</option>
              <option value="explanation_letter">Explanation letter</option>
              <option value="term_and_conditions">Terms and conditions</option>
            </SelectField>
            <label>
              Evidence file (PDF, PNG or JPEG; up to 1 MB)
              <input
                type="file"
                accept="application/pdf,image/png,image/jpeg"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            </label>
            <button
              type="button" className="btn"
              disabled={pending || !file || documents.length >= 10}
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
            <div className="row-gap" style={{ marginTop: 8 }}>
              {(["draft", "submit"] as const).map((action) => (
                <button
                  key={action} type="button"
                  className={action === "submit" ? "btn btn-primary" : "btn"}
                  disabled={pending || !documents.length}
                  onClick={event => {
                    const form = event.currentTarget.form;
                    if (!form) return;
                    const fields = new FormData(form);
                    try {
                      post(
                        "razorpay/disputes/" + selected.id + "/respond",
                        {
                          action,
                          amount: parseInrPaise(String(fields.get("contest"))),
                          summary: fields.get("summary"),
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
                type="button" className="btn"
                disabled={pending}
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
              <button type="button" className="btn" onClick={() => setSelected(null)}>
                Close response
              </button>
            </div>
          </form>
        )}
      </section>
    </div>
  );
}

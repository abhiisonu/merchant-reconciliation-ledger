import { parseInrPaise, todayInIndia } from "../lib/merchant.js";
import { useApiQuery } from "../lib/useApiQuery.js";
import { TextField } from "./Fields.js";
import { FinancialOperations } from "./FinancialOperations.js";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Modal } from "./Modal.js";
import { apiFetch, formatInr } from "../lib/api.js";

interface Link {
  id: string;
  amount: string;
  description: string;
  provider_id: string | null;
  url: string | null;
  status: string;
  payment_id: string | null;
  payment_reference: string | null;
}
interface Refund {
  id: string;
  link_id: string;
  amount: string;
  provider_id: string | null;
  status: string;
}
interface Status {
  enabled: boolean;
  mode: "test" | "live" | null;
  canManage: boolean;
}
function paise(value: string) {
  const result = parseInrPaise(value);
  if (result < 1 || result > 1_000_000_000)
    throw new Error("Amount is outside the supported range.");
  return result;
}
export function RazorpayCollection({
  close,
  onNotify,
}: {
  close: () => void;
  onNotify: (message: string, error?: boolean) => void;
}) {
  const qc = useQueryClient();
  const [financeOpen, setFinanceOpen] = useState(false);
  const status = useApiQuery<Status>(["razorpay-status"], "razorpay/status");
  const data = useApiQuery<{ links: Link[]; refunds: Refund[] }>(["razorpay-links"], "razorpay/links", {
    enabled: status.data?.enabled === true,
  });
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [refundTarget, setRefundTarget] = useState<Link | null>(null);
  const [refundAmount, setRefundAmount] = useState("");
  const [refundId, setRefundId] = useState(() => crypto.randomUUID());
  const [date, setDate] = useState(todayInIndia);
  const mutate = useMutation({
    mutationFn: async ({ path, body }: { path: string; body?: unknown }) =>
      apiFetch(path, { method: "POST", body: body ?? {} }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["razorpay-links"] });
      await qc.invalidateQueries({ queryKey: ["dashboard"] });
      onNotify("Razorpay status updated.");
    },
    onError: (error: Error) => {
      void qc.invalidateQueries({ queryKey: ["razorpay-links"] });
      onNotify(error.message, true);
    },
  });
  async function downloadReport() {
    try {
      const report = await apiFetch(
        "razorpay/settlements?date=" + encodeURIComponent(date),
      );
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(report, null, 2)], {
          type: "application/json",
        }),
      );
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "razorpay-settlements-" + date + ".json";
      anchor.click();
      URL.revokeObjectURL(url);
      onNotify("Report downloaded. Review and commit it in Imports.");
    } catch (error) {
      onNotify((error as Error).message, true);
    }
  }
  function submitLink(event: React.FormEvent) {
    event.preventDefault();
    try {
      mutate.mutate(
        {
          path: "razorpay/links",
          body: { id: requestId, amountPaise: paise(amount), description },
        },
        {
          onSuccess: () => {
            setAmount("");
            setDescription("");
            setRequestId(crypto.randomUUID());
          },
        },
      );
    } catch (error) {
      onNotify((error as Error).message, true);
    }
  }
  function submitRefund(event: React.FormEvent) {
    event.preventDefault();
    if (!refundTarget) return;
    try {
      mutate.mutate(
        {
          path: "razorpay/links/" + refundTarget.id + "/refunds",
          body: { id: refundId, amountPaise: paise(refundAmount) },
        },
        {
          onSuccess: () => {
            setRefundTarget(null);
            setRefundAmount("");
            setRefundId(crypto.randomUUID());
          },
        },
      );
    } catch (error) {
      onNotify((error as Error).message, true);
    }
  }
  return (
    <Modal
      open
      onClose={close}
      label="Razorpay payment collection"
      width="min(920px, 94vw)"
    >
      <div className="row-between">
        <h2>Payment collection</h2>
        <button className="btn" onClick={close}>
          Close
        </button>
      </div>
      {status.isPending ? (
        <p>Checking payment gateway configuration…</p>
      ) : status.isError ? (
        <p>Unable to check payment gateway configuration.</p>
      ) : !status.data?.enabled ? (
        <p>
          Razorpay collection is disabled for this workspace. An administrator
          must configure a merchant account on the server.
        </p>
      ) : (
        <>
          <p>
            Gateway mode{" "}
            <strong>
              {status.data.mode === "test" ? "Test payments" : "Live payments"}
            </strong>
            . Customers pay on Razorpay’s secure checkout page.
          </p>
          {status.data.canManage && (
            <form
              onSubmit={submitLink}
              className="card"
              style={{ marginBottom: 16 }}
            >
              <h3>Create payment link</h3>
              <div
                style={{
                  display: "flex",
                  gap: 12,
                  flexWrap: "wrap",
                  alignItems: "end",
                }}
              >
                <TextField
                  label="Amount (INR)"
                  type="text"
                  inputMode="decimal"
                  required
                  value={amount}
                  onValueChange={setAmount}
                />
                <TextField
                  label="Description"
                  required
                  maxLength={200}
                  value={description}
                  onValueChange={setDescription}
                />
                <button className="btn btn-primary" disabled={mutate.isPending}>
                  Create link
                </button>
              </div>
            </form>
          )}
          <div className="row-between">
            <h3>Payment links</h3>
            <button className="btn" onClick={() => void data.refetch()}>
              Refresh list
            </button>
          </div>
          {data.isError && (
            <p>Unable to load payment links. Retry the request.</p>
          )}
          {data.isPending && <p>Loading payment links…</p>}
          {data.data?.links.length === 0 && <p>No collection requests yet.</p>}
          {data.data?.links.map((link) => (
            <section
              className="card"
              key={link.id}
              style={{ marginBottom: 10 }}
            >
              <div className="row-between">
                <strong>
                  {link.description} · {formatInr(link.amount)}
                </strong>
                <span className="badge">{link.status}</span>
              </div>
              {link.payment_id && (
                <p>
                  Payment {link.payment_id} · {link.payment_reference}
                </p>
              )}
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                {link.url && link.status === "created" && (
                  <a
                    className="btn"
                    href={link.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Open checkout
                  </a>
                )}
                {link.url && link.status === "created" && (
                  <button
                    className="btn"
                    onClick={() =>
                      void navigator.clipboard
                        .writeText(link.url!)
                        .then(() => onNotify("Payment link copied."))
                        .catch(() =>
                          onNotify(
                            "Clipboard unavailable; open checkout to copy the URL.",
                            true,
                          ),
                        )
                    }
                  >
                    Copy link
                  </button>
                )}
                {status.data.canManage && (
                  <>
                    <button
                      className="btn"
                      disabled={mutate.isPending}
                      onClick={() =>
                        mutate.mutate(
                          link.status === "pending"
                            ? {
                                path: "razorpay/links",
                                body: {
                                  id: link.id,
                                  amountPaise: Number(link.amount),
                                  description: link.description,
                                },
                              }
                            : { path: "razorpay/links/" + link.id + "/sync" },
                        )
                      }
                    >
                      {link.status === "pending"
                        ? "Recover link"
                        : "Sync status"}
                    </button>
                    {link.status === "created" && (
                      <button
                        className="btn"
                        disabled={mutate.isPending}
                        onClick={() => {
                          if (
                            window.confirm("Cancel this unpaid checkout link?")
                          )
                            mutate.mutate({
                              path: "razorpay/links/" + link.id + "/cancel",
                            });
                        }}
                      >
                        Cancel link
                      </button>
                    )}
                    {link.status === "paid" && (
                      <button
                        className="btn"
                        disabled={mutate.isPending}
                        onClick={() => {
                          setRefundTarget(link);
                          setRefundAmount("");
                          setRefundId(crypto.randomUUID());
                        }}
                      >
                        Request refund
                      </button>
                    )}
                  </>
                )}
              </div>
              {data.data?.refunds
                .filter((r) => r.link_id === link.id)
                .map((r) => (
                  <div
                    className="row-between"
                    key={r.id}
                    style={{ marginTop: 8 }}
                  >
                    <span>
                      Refund {formatInr(r.amount)} · {r.status}
                      {r.provider_id ? " · " + r.provider_id : ""}
                    </span>
                    {status.data.canManage && r.status === "pending" && (
                      <button
                        className="btn"
                        disabled={mutate.isPending}
                        onClick={() =>
                          mutate.mutate({
                            path: "razorpay/refunds/" + r.id + "/sync",
                          })
                        }
                      >
                        Sync refund
                      </button>
                    )}
                  </div>
                ))}
            </section>
          ))}
          {refundTarget && (
            <form className="card" onSubmit={submitRefund}>
              <h3>Refund {refundTarget.description}</h3>
              <p>
                Confirm the amount. The gateway will initiate the refund.
                Accounting returns require independent bank debit evidence.
              </p>
              <TextField
                label="Refund amount (INR)"
                inputMode="decimal"
                required
                value={refundAmount}
                onValueChange={setRefundAmount}
              />
              <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                <button className="btn btn-primary" disabled={mutate.isPending}>
                  Confirm refund
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setRefundTarget(null)}
                >
                  Close refund
                </button>
              </div>
            </form>
          )}
          <button className="btn" onClick={() => setFinanceOpen(!financeOpen)}>
            {financeOpen
              ? "Hide financial operations"
              : "Bank sync, offsets and disputes"}
          </button>
          {financeOpen && <FinancialOperations onNotify={onNotify} />}
          <section className="card" style={{ marginTop: 16 }}>
            <h3>Settlement report</h3>
            <p>
              Download the provider report, then import it with the independent
              bank statement. Review any group containing refunds or adjustments
              before posting.
            </p>
            <label>
              Settlement date{" "}
              <input
                className="input"
                type="date"
                value={date}
                onChange={(event) => setDate(event.target.value)}
              />
            </label>
            <button
              className="btn"
              disabled={!date}
              onClick={() => void downloadReport()}
            >
              Download report
            </button>
          </section>
        </>
      )}
    </Modal>
  );
}

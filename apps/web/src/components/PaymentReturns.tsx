import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiFetch, formatInr } from "../lib/api.js";
import { Modal } from "./Modal.js";

interface Entry {
  id: string;
  kind: "refund" | "chargeback" | "reversal";
  reference: string;
  amountPaise: string;
  feePaise: string;
  date: string;
  journalId: string;
  reversed: boolean;
  reason: string;
}

export function PaymentReturns({
  payment,
  readOnly,
  close,
}: {
  payment: { id: string; externalId: string; unallocatedPaise: string };
  readOnly: boolean;
  close: () => void;
}) {
  const qc = useQueryClient();
  const path = `payments/${payment.id}/returns`;
  const entries = useQuery({
    queryKey: ["payment-returns", payment.id],
    queryFn: ({ signal }) => apiFetch<Entry[]>(path, { signal }),
  });
  const [kind, setKind] = useState("refund");
  const [reverse, setReverse] = useState<Entry | null>(null);
  const [reference, setReference] = useState("");
  const [date, setDate] = useState("");
  const [amount, setAmount] = useState("");
  const [fee, setFee] = useState("0");
  const [reason, setReason] = useState("");
  const [confirm, setConfirm] = useState(false);
  const write = useMutation({
    mutationFn: () =>
      apiFetch<{ journalId: string }>(
        reverse ? `payment-returns/${reverse.id}/reverse` : path,
        {
          body: {
            reference,
            date,
            reason,
            ...(reverse
              ? {}
              : {
                  kind,
                  amountPaise: amount,
                  feePaise: kind === "refund" ? "0" : fee,
                }),
          },
        },
      ),
    onSuccess: async () => {
      setConfirm(false);
      setReverse(null);
      setReference("");
      setAmount("");
      setReason("");
      await qc.invalidateQueries();
    },
  });
  const available = BigInt(payment.unallocatedPaise);
  return (
    <Modal
      open
      label="Refunds and chargebacks"
      onClose={close}
      width="min(700px,94vw)"
    >
      <h3>
        <strong>Refunds and chargebacks</strong>
      </h3>
      <p>Payment {payment.externalId}</p>
      {entries.isPending ? (
        <p>Loading activity…</p>
      ) : entries.isError ? (
        <button className="btn" onClick={() => void entries.refetch()}>
          Could not load activity. Retry
        </button>
      ) : !entries.data.length ? (
        <p>No returns recorded.</p>
      ) : (
        entries.data.map((e) => (
          <div className="hairline-row" key={e.id}>
            <div>
              <b>
                {e.kind} · {e.reference}
              </b>
              <p>
                {e.date} · {formatInr(e.amountPaise)} · Journal #{e.journalId}
              </p>
              <p>{e.reason}</p>
            </div>
            {e.reversed ? (
              <span>Reversed</span>
            ) : (
              !readOnly &&
              e.kind !== "reversal" && (
                <button
                  className="btn btn-sm"
                  onClick={() => {
                    setReverse(e);
                    setConfirm(false);
                    write.reset();
                  }}
                >
                  Reverse
                </button>
              )
            )}
          </div>
        ))
      )}
      {!readOnly && (
        <form
          style={{ display: "grid", gap: 8, marginTop: 12 }}
          onSubmit={(event) => {
            event.preventDefault();
            if (confirm) write.mutate();
            else {
              setConfirm(true);
              write.reset();
            }
          }}
        >
          <h4>
            {reverse ? "Reverse " + reverse.reference : "Record a bank debit"}
          </h4>
          <p>
            {reverse
              ? "Confirm the bank credit before posting a compensating journal."
              : "Use the confirmed bank debit. Unallocate any applied amount before returning it."}
          </p>
          <fieldset
            disabled={confirm}
            className="row-gap"
            style={{ flexWrap: "wrap" }}
          >
            {!reverse && (
              <>
                <label className="field">
                  Event
                  <select
                    className="input"
                    value={kind}
                    onChange={(e) => setKind(e.target.value)}
                  >
                    <option value="refund">Refund</option>
                    <option value="chargeback">Chargeback</option>
                  </select>
                </label>
                <label className="field">
                  Amount in paise
                  <input
                    className="input"
                    value={amount}
                    inputMode="numeric"
                    pattern="[1-9][0-9]{0,13}"
                    required
                    onChange={(e) => setAmount(e.target.value)}
                  />
                </label>
                {kind === "chargeback" && (
                  <label className="field">
                    Fee in paise
                    <input
                      className="input"
                      value={fee}
                      inputMode="numeric"
                      pattern="0|[1-9][0-9]{0,13}"
                      required
                      onChange={(e) => setFee(e.target.value)}
                    />
                  </label>
                )}
              </>
            )}
            <label className="field">
              Bank statement reference
              <input
                className="input"
                value={reference}
                required
                maxLength={64}
                onChange={(e) => setReference(e.target.value)}
              />
            </label>
            <label className="field">
              Booking date
              <input
                className="input"
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </label>
            <label className="field">
              Reason
              <input
                className="input"
                required
                minLength={3}
                maxLength={300}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
          </fieldset>
          {confirm && (
            <p>
              Post {reverse ? "reversal" : kind} of{" "}
              {formatInr(reverse?.amountPaise ?? amount)} against{" "}
              {payment.externalId}?
            </p>
          )}
          <div className="row-gap">
            {reverse && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setReverse(null);
                  setConfirm(false);
                }}
              >
                Cancel reversal
              </button>
            )}
            {confirm && (
              <button
                type="button"
                className="btn"
                onClick={() => setConfirm(false)}
              >
                Edit
              </button>
            )}
            <button
              className="btn btn-primary"
              disabled={
                write.isPending ||
                (!reverse && available === 0n)
              }
            >
              {confirm ? "Confirm and post" : "Review journal"}
            </button>
          </div>
        </form>
      )}
      {write.error && <p role="alert">{write.error.message}</p>}
      {write.isSuccess && (
        <p role="status">Posted journal #{write.data.journalId}</p>
      )}
      <button className="btn" onClick={close}>
        Close
      </button>
    </Modal>
  );
}

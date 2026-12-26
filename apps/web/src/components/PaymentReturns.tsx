import { useApiQuery } from "../lib/useApiQuery.js";
import { SelectField, TextField } from "./Fields.js";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiFetch, formatInr, makeIdempotencyKey } from "../lib/api.js";
import { invalidateKeys } from "../lib/queryKeys.js";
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
  fundingAccount?: string;
  offsetBatchId?: string|null;
  recoveredPrincipal?: string;
  recoveredFee?: string;
}

const emptyReturn = { kind: "refund", reference: "", date: "", amount: "", fee: "0", reason: "" };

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
  const entries = useApiQuery<Entry[]>(["payment-returns", payment.id], path);
  const [reverse, setReverse] = useState<Entry | null>(null);
  const [draft, setDraft] = useState(emptyReturn);
  const { kind, reference, date, amount, fee, reason } = draft;
  const [confirm, setConfirm] = useState(false);
  const charge = reverse?.feePaise ?? (kind === "chargeback" ? fee : "0");
  const write = useMutation({
    mutationFn: () => {
      const evidence = { reference, date, reason };
      const body = reverse ? evidence : { ...evidence, kind, amountPaise: amount, feePaise: charge };
      const idempotencyKey = reverse
        ? makeIdempotencyKey("rev-ret", reverse.id, reference, date, reason)
        : makeIdempotencyKey("pay-ret", payment.id, kind, reference, date, amount, fee, reason);
      const endpoint = reverse ? "payment-returns/" + reverse.id + "/reverse" : path;
      return apiFetch<{ journalId: string }>(endpoint, { body, idempotencyKey });
    },
    onSuccess: async () => {
      setConfirm(false);
      setReverse(null);
      setDraft(emptyReturn);
      await invalidateKeys(qc, ["payment-returns", "payments", "trial-balance", "journals", "ledger", "accounts", "dashboard"]);
    },
  });
  const available = BigInt(payment.unallocatedPaise);
  const principal = reverse?.amountPaise ?? amount;
  const valid = /^[1-9][0-9]{0,13}$/.test(principal) && /^(0|[1-9][0-9]{0,13})$/.test(charge);
  const exceeds = !reverse && valid && BigInt(principal) > available;
  return (
    <Modal
      open
      label="Refunds and chargebacks"
      onClose={() => {
        if (!write.isPending) close();
      }}
      width="min(700px,94vw)"
    >
      <div className="return-head">
        <div>
          <h3>Refunds and chargebacks</h3>
          <p>Payment {payment.externalId}</p>
        </div>
        <button type="button" className="btn btn-sm" onClick={close} disabled={write.isPending}>Close</button>
      </div>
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
              {(BigInt(e.recoveredPrincipal??"0")+BigInt(e.recoveredFee??"0"))>0n&&<p>Recovered {formatInr(e.recoveredPrincipal??"0")} principal and {formatInr(e.recoveredFee??"0")} fee.</p>}
              {e.offsetBatchId && <p>Deducted from gateway clearing in a mixed settlement.</p>}
            </div>
            {e.reversed ? (
              <span>Reversed</span>
            ) : (
              !readOnly &&
              e.kind !== "reversal" && !e.offsetBatchId && BigInt(e.recoveredPrincipal??"0")+BigInt(e.recoveredFee??"0")===0n && (
                <button
                  className="btn btn-sm"
                  disabled={write.isPending}
                  onClick={() => {
                    setReverse(e);
                    setDraft({ ...draft, reference: "", date: "", reason: "" });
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
          className="return-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!valid || exceeds || write.isPending) return;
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
            disabled={confirm || write.isPending}
            className="return-fields"
          >
            {!reverse && (
              <>
                <SelectField label="Event" labelClassName="field" className="input" value={kind}
                  onValueChange={kind => setDraft({ ...draft, kind, fee: "0" })}>
                  <option value="refund">Refund</option>
                  <option value="chargeback">Chargeback</option>
                </SelectField>
                <TextField label="Amount in paise" labelClassName="field" value={amount}
                  inputMode="numeric" pattern="[1-9][0-9]{0,13}" required
                  onValueChange={amount => setDraft({ ...draft, amount })} />
                {kind === "chargeback" && (
                  <TextField label="Fee in paise" labelClassName="field" value={fee}
                    inputMode="numeric" pattern="0|[1-9][0-9]{0,13}" required
                    onValueChange={fee => setDraft({ ...draft, fee })} />
                )}
              </>
            )}
            <TextField label="Bank statement reference" labelClassName="field" value={reference}
              required maxLength={64} onValueChange={reference => setDraft({ ...draft, reference })} />
            <TextField label="Booking date" labelClassName="field" type="date" required
              value={date} onValueChange={date => setDraft({ ...draft, date })} />
            <TextField label="Reason" labelClassName="field" required minLength={3} maxLength={300}
              value={reason} onValueChange={reason => setDraft({ ...draft, reason })} />
          </fieldset>
          {!reverse && <p>Unallocated amount <b>{formatInr(String(available))}</b></p>}
          {exceeds && <p role="alert">The return exceeds the unallocated amount.</p>}
          {valid && !exceeds && (
            <div className="return-total" aria-live="polite">
              <div className="row-between"><span>Principal</span><span>{formatInr(principal)}</span></div>
              {BigInt(charge) > 0n && <div className="row-between"><span>Fee</span><span>{formatInr(charge)}</span></div>}
              <strong className="row-between">
                <span>{reverse ? "Bank credit" : "Bank debit"}</span>
                <span>{formatInr(String(BigInt(principal) + BigInt(charge)))}</span>
              </strong>
              {confirm && <p>Post {reverse ? "reversal" : kind} against {payment.externalId}?</p>}
            </div>
          )}
          <div className="row-gap">
            {reverse && (
              <button
                type="button"
                disabled={write.isPending}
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
                disabled={write.isPending}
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
                exceeds || (!reverse && available === 0n)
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
    </Modal>
  );
}

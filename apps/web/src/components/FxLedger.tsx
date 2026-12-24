import { todayInIndia } from "../lib/merchant.js";
import { useApiQuery } from "../lib/useApiQuery.js";
import { SelectField, TextField } from "./Fields.js";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiFetch, formatInr } from "../lib/api.js";
import { Modal } from "./Modal.js";
type Invoice = {
  id: string;
  reference: string;
  currency: string;
  foreignMinor: string;
  functionalPaise: string;
  remaining: string;
  date: string;
  quoteSource: string;
};
type Bank = { id: string; reference: string; amount: string; date: string };
type Entry = {
  id: string;
  invoiceId: string;
  bankId: string;
  foreignMinor: string;
  carryingPaise: string;
  bankPaise: string;
  feePaise: string;
  date: string;
  journalId: string;
};
type Data = {
  invoices: Invoice[];
  banks: Bank[];
  settlements: Entry[];
  canManage: boolean;
};
const currencies = [
  "USD",
  "EUR",
  "GBP",
  "JPY",
  "AED",
  "SGD",
  "AUD",
  "CAD",
  "KWD",
  "BHD",
  "OMR",
];
export function FxLedger({
  close,
  onNotify,
  readOnly,
}: {
  close: () => void;
  onNotify: (message: string, error?: boolean) => void;
  readOnly: boolean;
}) {
  const qc = useQueryClient(),
    data = useApiQuery<Data>(["fx"], "fx");
  const [id, setId] = useState(() => crypto.randomUUID()),
    [reference, setReference] = useState(""),
    [currency, setCurrency] = useState("USD"),
    [minor, setMinor] = useState(""),
    [numerator, setNumerator] = useState(""),
    [denominator, setDenominator] = useState("1"),
    [quoteSource, setQuoteSource] = useState(""),
    [date, setDate] = useState(todayInIndia);
  const [target, setTarget] = useState<Invoice | null>(null),
    [bankId, setBankId] = useState(""),
    [paid, setPaid] = useState(""),
    [fee, setFee] = useState("0"),
    [source, setSource] = useState(""),
    [settleId, setSettleId] = useState(() => crypto.randomUUID());
  const action = useMutation({
    mutationFn: ({ path, body }: { path: string; body: unknown }) =>
      apiFetch(path, { method: "POST", body }),
    onSuccess: async () => {
      await qc.invalidateQueries();
      onNotify("Foreign currency journal posted.");
    },
    onError: (error: Error) => onNotify(error.message, true),
  });
  return (
    <Modal
      open
      onClose={close}
      label="Foreign currency ledger"
      width="min(900px,94vw)"
    >
      <div className="row-between">
        <h2>Foreign currency ledger</h2>
        <button className="btn" onClick={close}>
          Close
        </button>
      </div>
      <p>
        Functional reporting remains INR. Record original foreign minor units
        and an independently sourced quote in INR paise per foreign minor unit.
        Settlement uses the exact credited bank amount; the difference from the
        historical carrying value becomes realized FX gain or loss.
      </p>
      {!readOnly && data.data?.canManage && (
        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault();
            action.mutate(
              {
                path: "fx/invoices",
                body: {
                  id,
                  reference,
                  currency,
                  foreignMinor: minor,
                  quoteNumerator: numerator,
                  quoteDenominator: denominator,
                  quoteSource,
                  date,
                },
              },
              {
                onSuccess: () => {
                  setId(crypto.randomUUID());
                  setReference("");
                  setMinor("");
                },
              },
            );
          }}
        >
          <h3>Book foreign invoice</h3>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <TextField label="Reference" required value={reference} onValueChange={setReference} />
            <SelectField label="Currency" className="input" value={currency} onValueChange={setCurrency}>
              {currencies.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </SelectField>
            <TextField
              label="Foreign minor units"
              required
              pattern="[1-9][0-9]*"
              value={minor}
              onValueChange={setMinor}
            />
            <TextField
              label="Quote numerator (INR paise)"
              required
              pattern="[1-9][0-9]*"
              value={numerator}
              onValueChange={setNumerator}
            />
            <TextField
              label="Quote denominator (foreign minor units)"
              required
              pattern="[1-9][0-9]*"
              value={denominator}
              onValueChange={setDenominator}
            />
            <TextField
              label="Quote evidence/reference"
              required
              value={quoteSource}
              onValueChange={setQuoteSource}
            />
            <TextField label="Booking date" type="date" required value={date} onValueChange={setDate} />
          </div>
          <button className="btn btn-primary" disabled={action.isPending}>
            Post invoice
          </button>
        </form>
      )}
      {data.isError && <p>Unable to load foreign currency ledger.</p>}
      {data.data?.invoices.map((row) => (
        <section className="card" key={row.id}>
          <strong>
            {row.reference} · {row.currency} {row.foreignMinor} minor units
          </strong>
          <p>
            Historical value {formatInr(row.functionalPaise)} · Outstanding{" "}
            {row.remaining} minor units · {row.quoteSource}
          </p>
          {!readOnly && data.data?.canManage && BigInt(row.remaining) > 0n && (
            <button
              className="btn"
              onClick={() => {
                setTarget(row);
                setPaid(row.remaining);
                setBankId("");
                setSource("");
                setFee("0");
                setSettleId(crypto.randomUUID());
              }}
            >
              Record FX settlement
            </button>
          )}
        </section>
      ))}
      {target && (
        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault();
            action.mutate(
              {
                path: "fx/invoices/" + target.id + "/settlements",
                body: {
                  id: settleId,
                  bankId,
                  foreignMinor: paid,
                  feePaise: fee,
                  evidenceReference: source,
                },
              },
              { onSuccess: () => setTarget(null) },
            );
          }}
        >
          <h3>Settle {target.reference}</h3>
          <SelectField
            label="Bank credit"
            required
            className="input"
            value={bankId}
            onValueChange={setBankId}
          >
            <option value="">Select unused credit</option>
            {data.data?.banks.map((row) => (
              <option key={row.id} value={row.id} disabled={row.date < target.date}>
                {row.id} · {formatInr(row.amount)} · {row.date}
              </option>
            ))}
          </SelectField>
          <TextField
            label="Foreign minor units received"
            required
            pattern="[1-9][0-9]*"
            value={paid}
            onValueChange={setPaid}
          />
          <TextField
            label="Verified INR fees (paise)"
            required
            pattern="(0|[1-9][0-9]*)"
            value={fee}
            onValueChange={setFee}
          />
          <TextField
            label="Conversion statement reference"
            required
            value={source}
            onValueChange={setSource}
          />
          <button
            className="btn btn-primary"
            disabled={action.isPending || !bankId}
          >
            Post settlement
          </button>
          <button className="btn" type="button" onClick={() => setTarget(null)}>
            Cancel
          </button>
        </form>
      )}
      <h3>Settlements</h3>
      {data.data?.settlements.map((row) => (
        <p key={row.id}>
          {row.bankId} · credited {formatInr(row.bankPaise)} · carrying{" "}
          {formatInr(row.carryingPaise)} · FX difference{" "}
          {formatInr(
            (
              BigInt(row.bankPaise) +
              BigInt(row.feePaise) -
              BigInt(row.carryingPaise)
            ).toString(),
          )}{" "}
          · Journal #{row.journalId}
        </p>
      ))}
    </Modal>
  );
}

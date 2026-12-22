import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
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
    data = useQuery({ queryKey: ["fx"], queryFn: () => apiFetch<Data>("fx") });
  const [id, setId] = useState(() => crypto.randomUUID()),
    [reference, setReference] = useState(""),
    [currency, setCurrency] = useState("USD"),
    [minor, setMinor] = useState(""),
    [numerator, setNumerator] = useState(""),
    [denominator, setDenominator] = useState("1"),
    [quoteSource, setQuoteSource] = useState(""),
    [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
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
            <label>
              Reference
              <input
                required
                className="input"
                value={reference}
                onChange={(e) => setReference(e.target.value)}
              />
            </label>
            <label>
              Currency
              <select
                className="input"
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
              >
                {currencies.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
            <label>
              Foreign minor units
              <input
                required
                pattern="[1-9][0-9]*"
                className="input"
                value={minor}
                onChange={(e) => setMinor(e.target.value)}
              />
            </label>
            <label>
              Quote numerator (INR paise)
              <input
                required
                pattern="[1-9][0-9]*"
                className="input"
                value={numerator}
                onChange={(e) => setNumerator(e.target.value)}
              />
            </label>
            <label>
              Quote denominator (foreign minor units)
              <input
                required
                pattern="[1-9][0-9]*"
                className="input"
                value={denominator}
                onChange={(e) => setDenominator(e.target.value)}
              />
            </label>
            <label>
              Quote evidence/reference
              <input
                required
                className="input"
                value={quoteSource}
                onChange={(e) => setQuoteSource(e.target.value)}
              />
            </label>
            <label>
              Booking date
              <input
                type="date"
                required
                className="input"
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </label>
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
          <label>
            Bank credit
            <select
              required
              className="input"
              value={bankId}
              onChange={(e) => setBankId(e.target.value)}
            >
              <option value="">Select unused credit</option>
              {data.data?.banks.map((row) => (
                <option
                  key={row.id}
                  value={row.id}
                  disabled={row.date < target.date}
                >
                  {row.id} · {formatInr(row.amount)} · {row.date}
                </option>
              ))}
            </select>
          </label>
          <label>
            Foreign minor units received
            <input
              required
              pattern="[1-9][0-9]*"
              className="input"
              value={paid}
              onChange={(e) => setPaid(e.target.value)}
            />
          </label>
          <label>
            Verified INR fees (paise)
            <input
              required
              pattern="(0|[1-9][0-9]*)"
              className="input"
              value={fee}
              onChange={(e) => setFee(e.target.value)}
            />
          </label>
          <label>
            Conversion statement reference
            <input
              required
              className="input"
              value={source}
              onChange={(e) => setSource(e.target.value)}
            />
          </label>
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

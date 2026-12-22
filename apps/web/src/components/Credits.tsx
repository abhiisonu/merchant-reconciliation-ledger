import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, useEffect } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Search,
  X,
  ArrowRight,
} from "lucide-react";
import { apiFetch, formatInr as money, makeIdempotencyKey } from "../lib/api.js";
import { invalidateKeys } from "../lib/queryKeys.js";
import { difference } from "../lib/statement.js";
import { Modal } from "./Modal.js";
import "./credits.css";

type Credit = {
  id: string;
  date: string;
  reference: string;
  amount: string;
  booked: string;
  status: "unmatched" | "settled" | "reversed" | "difference";
};
type Report = {
  summary: {
    received: string;
    booked: string;
    gap: string;
    total: number;
    settled: number;
  };
  items: Credit[];
  more: boolean;
};
type Candidate = {
  payout: string;
  payment: string;
  gross: string;
  fee: string;
  date: string;
};
type Trace = {
  credit: Credit & { rowNumber: number; digest: string };
  options: Candidate[];
  tooMany: boolean;
  payouts: (Candidate & {
    net: string;
    reportedFee: string;
    actor: string;
    explanation: string;
    allocations: { invoice: string; amount: string }[];
  })[];
  offsets?: {reference:string;kind:string;amount:string;fee:string;journal:string}[];
  recoveries?: {reference:string;kind:string;amount:string;fee:string;journal:string}[];
  adjustments?: {reference:string;amount:string;description:string;journal:string;account:string|null;reviewJournal:string|null}[];
  fx?: {journal:string;foreignMinor:string;currency:string;carrying:string;bank:string;fee:string;reference:string};
  entries: {
    journal: string;
    source: string;
    date: string;
    account: string;
    amount: string;
  }[];
  issues: { reason: string; status: string; note: string | null }[];
  proposals: { title: string; status: string; explanation: string }[];
};
const labels = {
  unmatched: "Unposted",
  settled: "Settled",
  reversed: "Reversed",
  difference: "Difference",
};
function State({ credit }: { credit: Credit }) {
  return (
    <span className={"credit-state " + credit.status}>
      {labels[credit.status]}
    </span>
  );
}
function date(s: string) {
  return new Date(s + "T00:00:00Z").toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

export function CreditTrace({
  id,
  close,
  readOnly,
}: {
  id: string;
  close: () => void;
  readOnly: boolean;
}) {
  const qc = useQueryClient();
  const path = "credits/" + encodeURIComponent(id);
  const { data, isError, refetch } = useQuery({
    queryKey: ["credit", id],
    queryFn: ({ signal }) => apiFetch<Trace>(path, { signal }),
    staleTime: 0,
  });
  const [choice, select] = useState("");
  const [note, write] = useState("");
  const [confirm, setConfirm] = useState(false);
  const settle = useMutation({
    mutationFn: () =>
      apiFetch<{ journalId: string }>(path + "/settle", {
        body: { payout: choice, reason: note },
        idempotencyKey: makeIdempotencyKey("settle-credit", id, choice, note),
      }),
    onSuccess: async () => {
      await invalidateKeys(qc, [
        "credit", "credits", "dashboard", "trial-balance", "journals", "ledger",
        "exceptions", "proposals", "settlements", "accounts", "audit-events",
        "audit-merkle-summary", "integrity",
      ]);
    },
    onError: () => {
      setConfirm(false);
      void refetch();
    },
  });
  const picked = data?.options.find((x) => x.payout === choice);
  return (
    <Modal
      open
      label="Bank credit details"
      width="min(690px,94vw)"
      onClose={() => {
        if (!settle.isPending) close();
      }}
    >
      <div className="credit-trace">
        <div className="row-between">
          <h3>Bank credit details</h3>
          <button
            className="btn btn-sm"
            aria-label="Close bank details"
            disabled={settle.isPending}
            onClick={close}
          >
            <X size={15} />
          </button>
        </div>
        {isError ? (
          <button className="btn" onClick={() => void refetch()}>
            Could not load credit. Retry
          </button>
        ) : !data ? (
          <p>Loading evidence…</p>
        ) : (
          <>
            <div className="credit-hero">
              <div>
                <b>{id}</b>
                <p>
                  {date(data.credit.date)} · Ref. {data.credit.reference}
                </p>
              </div>
              <div>
                <strong className="mono">{money(data.credit.amount)}</strong>
                <State credit={data.credit} />
              </div>
            </div>
            {settle.isSuccess && (
              <div role="status">
                Posted journal #{settle.data.journalId}. Both exceptions
                resolved.
              </div>
            )}
            {!!data.offsets?.length && (
              <section>
                <h4>Gateway deductions</h4>
                {data.offsets.map(row => (
                  <div className="row-between" key={row.reference}>
                    <span>{row.kind} · {row.reference} · Journal #{row.journal}</span>
                    <strong>{money((BigInt(row.amount) + BigInt(row.fee)).toString())}</strong>
                  </div>
                ))}
              </section>
            )}
            {!!data.recoveries?.length && <section><h4>Gateway recovery credits</h4>
              {data.recoveries.map(row=><div className="row-between" key={row.reference}>
                <span>{row.reference} · Journal #{row.journal}</span><strong>{money((BigInt(row.amount)+BigInt(row.fee)).toString())}</strong>
              </div>)}</section>}
            {!!data.adjustments?.length && <section><h4>Gateway statement adjustments</h4>
              {data.adjustments.map(row=><div key={row.reference} className="row-between"><span>{row.reference} · {row.description} · {row.account??"Awaiting accounting review"}</span><strong>{money(row.amount)}</strong></div>)}
            </section>}
            {data.fx&&<section><h4>Foreign currency settlement</h4><p>{data.fx.reference} · {data.fx.currency} {data.fx.foreignMinor} minor units · Carrying value {money(data.fx.carrying)} · Fee {money(data.fx.fee)} · Journal #{data.fx.journal}</p></section>}
            {data.payouts.map((p) => (
              <section key={p.payout}>
                <h4>
                  {p.payout} <ArrowRight size={14} /> {id}
                </h4>
                <div className="credit-amounts">
                  <span>
                    Gross<b>{money(p.gross)}</b>
                  </span>
                  <span>
                    Fee<b>− {money(p.fee)}</b>
                  </span>
                  <span>
                    {data.offsets?.length || data.recoveries?.length || data.adjustments?.length ? "Before adjustments" : "Net credit"}<b>{money(p.net)}</b>
                  </span>
                </div>
                {p.reportedFee !== p.fee && (
                  <p>
                    Reported fee {money(p.reportedFee)}. Posted fee reflects the
                    approved bank difference.
                  </p>
                )}
                <p>
                  Payment <b>{p.payment}</b> {p.actor && <>· Approved by {p.actor}</>}
                </p>
                {p.allocations.length === 0 ? (
                  <p>No active invoice allocations.</p>
                ) : (
                  p.allocations.map((a) => (
                    <div key={a.invoice} className="row-between">
                      <span>Applied to {a.invoice}</span>
                      <b className="mono">{money(a.amount)}</b>
                    </div>
                  ))
                )}
                <p>{p.explanation}</p>
              </section>
            ))}
            {data.entries.length > 0 && (
              <section>
                <h4>Journal entries</h4>
                {data.entries.map((r, i) => (
                  <div key={i}>
                    {r.journal !== data.entries[i - 1]?.journal && (
                      <p>
                        #{r.journal} · {r.source} · {date(r.date)}
                      </p>
                    )}
                    <div className="row-between">
                      <span>{r.account}</span>
                      <b className="mono">
                        {BigInt(r.amount) > 0n ? "Dr" : "Cr"}{" "}
                        {money(r.amount.replace(/^-/, ""))}
                      </b>
                    </div>
                  </div>
                ))}
              </section>
            )}
            {data.proposals.map((p, i) => (
              <p key={i}>
                <b>
                  {p.title} · {p.status}
                </b>
                <br />
                {p.explanation}
              </p>
            ))}
            {data.issues.map((r, i) => (
              <p key={i}>
                <b>Exception · {r.status}</b>
                <br />
                {r.reason}
                {r.note && <> · {r.note}</>}
              </p>
            ))}
            {!data.payouts.length &&
              !data.proposals.length &&
              !data.options.length && (
                <p>
                  {data.tooMany
                    ? "More than 20 candidates. Verify the payout report before proceeding."
                    : "No eligible booked payout. Check the payment and payout records, then run reconciliation."}
                </p>
              )}
            {data.options.length > 0 && !readOnly && !settle.isSuccess && (
              <section>
                <h4>Review a missing reference</h4>
                <p>
                  The amounts agree but the bank reference does not identify a
                  payout. Verify the source documents before posting.
                </p>
                <label className="field">
                  Payout
                  <select
                    className="input"
                    disabled={confirm}
                    value={choice}
                    onChange={(e) => select(e.target.value)}
                  >
                    <option value="">Select a payout</option>
                    {data.options.map((o) => (
                      <option key={o.payout} value={o.payout}>
                        {o.payout} · {o.payment} · {date(o.date)}
                      </option>
                    ))}
                  </select>
                </label>
                {picked && (
                  <>
                    <div className="credit-amounts">
                      <span>
                        Clearing credit<b>{money(picked.gross)}</b>
                      </span>
                      <span>
                        Fee debit<b>{money(picked.fee)}</b>
                      </span>
                      <span>
                        Bank debit<b>{money(data.credit.amount)}</b>
                      </span>
                    </div>
                    <label className="field">
                      Evidence for this match
                      <textarea
                        className="textarea"
                        placeholder="Record the processor confirmation or statement reference"
                        disabled={confirm}
                        maxLength={300}
                        value={note}
                        onChange={(e) => write(e.target.value)}
                      />
                    </label>
                    {confirm ? (
                      <>
                        <p>Post this settlement and resolve both exceptions?</p>
                        <div className="row-gap">
                          <button
                            className="btn"
                            disabled={settle.isPending}
                            onClick={() => setConfirm(false)}
                          >
                            Edit
                          </button>
                          <button
                            className="btn btn-primary"
                            disabled={settle.isPending}
                            onClick={() => settle.mutate()}
                          >
                            Post settlement
                          </button>
                        </div>
                      </>
                    ) : (
                      <button
                        className="btn btn-primary"
                        disabled={note.trim().length < 10}
                        onClick={() => setConfirm(true)}
                      >
                        Review settlement
                      </button>
                    )}
                  </>
                )}
              </section>
            )}
            {settle.error && <p role="alert">{settle.error.message}</p>}
            <details>
              <summary>Source file · row {data.credit.rowNumber}</summary>
              <p>SHA-256</p>
              <code>{data.credit.digest}</code>
            </details>
          </>
        )}
      </div>
    </Modal>
  );
}

export function Credits({ readOnly }: { readOnly: boolean }) {
  const [filter, setFilter] = useState("all"),
    [page, setPage] = useState(0),
    [input, setInput] = useState(""),
    [search, setSearch] = useState(""),
    [id, open] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => {
      setPage(0);
      setSearch(input.trim());
    }, 200);
    return () => clearTimeout(timer);
  }, [input]);
  const { data, isError, refetch } = useQuery({
    queryKey: ["credits", filter, search, page],
    queryFn: ({ signal }) =>
      apiFetch<Report>(
        "credits?" +
          new URLSearchParams({ filter, search, page: String(page) }),
        { signal },
      ),
  });
  const summary = data?.summary;
  return (
    <section className="card credit-panel" aria-label="Bank reconciliation">
      <div className="credit-summary">
        <h3>Reconciliation totals</h3>
        {summary ? (
          <>
            <p>All {summary.total} statement credits · Unfiltered</p>
            <dl>
              <div><dt>Statement credits</dt><dd>{money(summary.received)}</dd></div>
              <div><dt>Posted settlements</dt><dd>{money(summary.booked)}</dd></div>
              <div><dt>Net difference</dt><dd>{money(summary.gap)}</dd></div>
            </dl>
            <div className="settlement-progress">
              <div className="row-between">
                <span>{summary.settled} settled</span>
                <span>{summary.total - summary.settled} outstanding</span>
              </div>
              {summary.total > 0 && <progress aria-label="Settled credits" max={summary.total} value={summary.settled}/>}
            </div>
          </>
        ) : <p>{isError ? "Totals unavailable" : "Loading totals…"}</p>}
      </div>
      <div className="credit-list">
        <h3>Bank reconciliation</h3>
        <div className="credit-controls">
          <div className="row-gap credit-tabs">
            {["all", "open", "settled"].map((v, i) => (
              <button
                key={v}
                className="btn btn-sm"
                aria-pressed={filter === v}
                onClick={() => {
                  setPage(0);
                  setFilter(v);
                }}
              >
                {["All credits", "Outstanding", "Settled"][i]}
              </button>
            ))}
          </div>
          <label>
            <Search size={14} />
            <input
              type="search"
              maxLength={64}
              placeholder="Search ID or reference"
              aria-label="Search bank credits"
              value={input}
              onChange={(e) => setInput(e.target.value)}
            />
          </label>
        </div>
        {isError ? (
          <button className="btn" onClick={() => void refetch()}>
            Could not load credits. Retry
          </button>
        ) : !data ? (
          <p>Loading credits…</p>
        ) : data.items.length === 0 ? (
          <div className="empty-state">
            <p>{data.summary.total === 0 ? "No bank credits imported yet." : "No credits match these filters."}</p>
            {(input || filter !== "all") && <button className="btn btn-sm" onClick={() => {
              setInput(""); setSearch(""); setPage(0); setFilter("all");
            }}>Clear filters</button>}
          </div>
        ) : (
          <>
          <div className="credit-head" aria-hidden="true">
            <span>Credit / Reference</span><span>Date</span><span>Status</span>
            <span>Statement</span><span>Posted</span><span>Difference</span><span/>
          </div>
          {data.items.map((r) => (
            <button
              key={r.id}
              className="credit-row"
              onClick={() => open(r.id)}
            >
              <span>
                <b title={r.id}>{r.id}</b>
                <small title={r.reference}>{r.reference}</small>
              </span>
              <time dateTime={r.date}>{date(r.date)}</time>
              <State credit={r} />
              <span className="credit-money"><small>Statement</small>{money(r.amount)}</span>
              <span className="credit-money"><small>Posted</small>{money(r.booked)}</span>
              <span className={`credit-money variance ${r.amount === r.booked ? "zero" : ""}`}><small>Difference</small>{money(difference(r.amount,r.booked))}</span>
              <ChevronRight size={16} />
            </button>
          ))}
          </>
        )}
        {(page > 0 || data?.more) && (
          <div className="row-gap">
            <button
              className="btn btn-sm"
              disabled={!page}
              onClick={() => setPage(page - 1)}
            >
              <ChevronLeft size={14} />
              Previous
            </button>
            Page {page + 1}
            <button
              className="btn btn-sm"
              disabled={!data?.more}
              onClick={() => setPage(page + 1)}
            >
              Next
              <ChevronRight size={14} />
            </button>
          </div>
        )}
      </div>
      {id && <CreditTrace id={id} close={() => open("")} readOnly={readOnly} />}
    </section>
  );
}

import { journalTotals } from "../lib/statement.js";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { invalidateKeys } from "../lib/queryKeys";
import { Check, Clock, Eye, Network, Play, X } from "lucide-react";
import { useState } from "react";
import { CopyValue } from "../components/CopyButton.js";
import { Modal } from "../components/Modal.js";
import { apiFetch, formatInr, makeIdempotencyKey } from "../lib/api.js";

const MAX_EXACT_APPROVALS = 50;

interface QueueDiff {
  before: number;
  after: number;
  added: number;
  updated: number;
  removed: number;
  examples: { change: "added" | "updated" | "removed"; description: string }[];
}

interface DryRun {
  tolerancePaise: string;
  ambiguousCount: number;
  proposals: QueueDiff;
  exceptions: QueueDiff;
  keptClosed: number;
}

function QueueChanges({ name, diff }: { name: string; diff: QueueDiff }) {
  return (
    <section style={{ paddingBlock: 14, borderTop: "1px solid var(--border)" }}>
      <div className="row-between">
        <strong>{name}</strong>
        <span className="mono">{diff.before} now → {diff.after} after run</span>
      </div>
      <p className="page-sub" style={{ marginBlock: 8 }}>
        {diff.added} added · {diff.updated} updated · {diff.removed} removed from queue
      </p>
      {diff.examples.length > 0 && (
        <ul style={{ paddingLeft: 18, marginBottom: 0, fontSize: 13, overflowWrap: "anywhere" }}>
          {diff.examples.map((example, index) => (
            <li key={index} style={{ marginTop: 6 }}>
              {example.description} <span className="badge badge-neutral">{example.change}</span>
            </li>
          ))}
        </ul>
      )}
      {diff.added + diff.updated + diff.removed > diff.examples.length && (
        <small>Showing the first {diff.examples.length} changes.</small>
      )}
    </section>
  );
}

interface FlowSolveResult {
  kind: "empty" | "unique" | "ambiguous";
  totalFlowPaise?: string;
  edges?: { paymentId: string; invoiceId: string; amountPaise: string }[];
  reason?: string;
}

interface Proposal {
  id: string;
  runId: string | null;
  key: string;
  ruleId: string;
  ruleVersion: string;
  title: string;
  explanation: string;
  confidence: string;
  date: string;
  evidence: string[];
  discrepancyPaise: string;
  legs: [string, string][];
  status: string;
}

export default function ReconciliationView({
  onNotify,
  readOnly,
}: {
  onNotify: (msg: string, isError?: boolean) => void;
  readOnly: boolean;
}) {
  const qc = useQueryClient();
  const [filter, setFilter] = useState("pending");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tolerancePaise, setTolerancePaise] = useState("0");
  const [flowResult, setFlowResult] = useState<FlowSolveResult | null>(null);
  const [decision, setDecision] = useState<{
    proposal: Proposal;
    outcome: "approved" | "rejected";
  } | null>(null);
  const [batch, setBatch] = useState<Proposal[]>([]);
  const [visibleLimit, setVisibleLimit] = useState(80);

  const proposalDebit = (p: Proposal) => journalTotals(p.legs).debit;
  const proposalAmount = (p: Proposal) => formatInr(proposalDebit(p).toString());

  const { data = [], isLoading, error, refetch } = useQuery({
    queryKey: ["proposals", filter],
    queryFn: ({ signal }) =>
      apiFetch<Proposal[]>(`reconciliation/proposals?status=${filter}`, { signal }),
  });

  const formatStoryText = (text: string) =>
    text.replace(/\b(\d+)p\b/g, (_m, p) => {
      try {
        return formatInr(p);
      } catch {
        return _m;
      }
    });

  const formatEvidenceBadge = (ev: string) => {
    const [kind, ...rest] = ev.split("/");
    return { kind: (kind ?? "record").toUpperCase(), ref: rest.join("/") || ev };
  };

  const activeProposal = data.find((p) => p.id === selectedId) ?? data[0] ?? null;

  const totals = journalTotals(activeProposal?.legs ?? []);
  const validTolerance = /^(0|[1-9]\d{0,6})$/.test(tolerancePaise);
  const preview = useMutation({
    mutationFn: (tolerance: string) =>
      apiFetch<DryRun>(`reconciliation/dry-run?tolerancePaise=${encodeURIComponent(tolerance)}`),
    onError: (e: Error) => onNotify(e.message, true),
  });
  const runNow = useMutation({
    mutationFn: (tolerance: string) =>
      apiFetch("reconciliation/run", { body: { tolerancePaise: tolerance } }),
    onSuccess: () => {
      setFlowResult(null);
      void invalidateKeys(qc, ["proposals", "exceptions", "dashboard", "credit", "credits", "audit-events", "audit-merkle-summary"]);
      onNotify("Reconciliation pass completed");
    },
    onError: (e: Error) => onNotify(e.message, true),
  });

  const flowSolveMut = useMutation({
    mutationFn: () => apiFetch<FlowSolveResult>("reconciliation/flow-solve", { body: {} }),
    onSuccess: (res) => {
      setFlowResult(res);
      onNotify(`Edmonds-Karp bipartite analysis: ${res.kind}`);
    },
    onError: (e: Error) => onNotify(e.message, true),
  });

  const runAsync = useMutation({
    mutationFn: (tolerance: string) =>
      apiFetch<{ jobId: string }>("reconciliation/run-async", { body: { tolerancePaise: tolerance } }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["jobs"] });
      onNotify(`Queued background reconciliation job ${r.jobId.slice(0, 8)}`);
    },
    onError: (e: Error) => onNotify(e.message, true),
  });

  const refreshDecisions = () => {
    setFlowResult(null);
    return invalidateKeys(qc, ["proposals", "dashboard", "trial-balance", "journals", "ledger", "accounts",
      "invoices", "payments", "allocations", "settlements", "credits", "credit", "audit-events",
      "audit-merkle-summary", "workspace-legacy", "integrity"]);
  };
  const review = useMutation({
    mutationFn: (p: { key: string; runId: string | null; outcome: "approved" | "rejected"; evidence: string[] }) =>
      apiFetch("reconciliation/proposals/review", { body: p }),
    onSuccess: (_d, vars) => {
      setDecision(null);
      void refreshDecisions();
      onNotify(`Proposal ${vars.key} ${vars.outcome}`);
    },
    onError: (e: Error) => {
      setDecision(null);
      void qc.invalidateQueries({ queryKey: ["proposals"] });
      onNotify(e.message, true);
    },
  });

  const exactPending = data.filter((p) =>
    p.status === "pending" && p.confidence === "exact" && p.discrepancyPaise === "0" && p.runId && journalTotals(p.legs).balanced,
  );
  const approveExact = useMutation({
    mutationFn: (proposals: Proposal[]) =>
      apiFetch<{ approved: number }>("reconciliation/proposals/approve-exact", {
        body: { proposals: proposals.map(({ key, runId, evidence }) => ({ key, runId, evidence })) },
        idempotencyKey: makeIdempotencyKey(
          "approve-exact",
          ...proposals.map((p) => `${p.runId}:${p.key}`).sort(),
        ),
      }),
    onSuccess: ({ approved }) => onNotify(`Approved and posted ${approved} exact proposals`),
    onError: (e: Error) => onNotify(e.message, true),
    onSettled: refreshDecisions,
  });
  const bulkBusy = approveExact.isPending;

  return (
    <>
      {decision && (
        <Modal open label="Confirm proposal decision" onClose={() => {
          if (!review.isPending) { review.reset(); setDecision(null); }
        }}>
          <div className="review-confirm">
            <h3>{decision.outcome === "approved" ? "Post this entry?" : "Reject this match?"}</h3>
            <div className="row-between">
              <strong>{decision.proposal.title}</strong>
              <strong>{proposalAmount(decision.proposal)}</strong>
            </div>
            <p>{formatStoryText(decision.proposal.explanation)}</p>
            <div className="mono">{decision.proposal.evidence.join(" · ")}</div>
            <p>{decision.outcome === "approved"
              ? "Approval posts a journal entry. To undo it, you’ll need to record a reversal."
              : "This moves the proposal to Rejected without posting an entry."}</p>
            {review.isError && <p role="alert">{review.error.message}</p>}
            <div className="row-gap">
              <button className="btn" disabled={review.isPending}
                onClick={() => { review.reset(); setDecision(null); }}>Cancel</button>
              <button className="btn btn-accent" disabled={review.isPending || (decision.outcome === "approved" && !journalTotals(decision.proposal.legs).balanced)}
                onClick={() => review.mutate({
                  key: decision.proposal.key,
                  runId: decision.proposal.runId,
                  outcome: decision.outcome,
                  evidence: decision.proposal.evidence,
                })}>
                {review.isPending ? "Saving…" : decision.outcome === "approved" ? "Confirm posting" : "Confirm rejection"}
              </button>
            </div>
          </div>
        </Modal>
      )}
      <div className="page-header review-header">
        <div>
          <h2 className="page-title">Reconciliation</h2>
          <span className="page-sub">
            {readOnly ? "Inspect proposed matches and journal entries." : "Review matches before posting them to the ledger."}
          </span>
        </div>
        <div className="segmented-control" role="tablist" aria-label="Filter proposal status">
            {(["pending", "approved", "rejected"] as const).map((status) => (
              <button
                key={status}
                role="tab"
                aria-selected={filter === status}
                className={`segmented-btn ${filter === status ? "active" : ""}`}
                onClick={() => {
                  setFilter(status);
                  setSelectedId(null);
                }}
              >
                {status[0]!.toUpperCase() + status.slice(1)}
              </button>
            ))}
          </div>
        <div className="row-gap review-tools">
          <label className="row-gap" style={{ fontSize: 13 }}>
            Tolerance (paise)
            <input
              className="input mono"
              style={{ width: 96 }}
              value={tolerancePaise}
              inputMode="numeric"
              onChange={(e) => setTolerancePaise(e.target.value)}
              title="Settlement fee tolerance in paise"
              aria-label="Tolerance paise"
              aria-invalid={!validTolerance}
              disabled={preview.isPending}
            />
          </label>
          {!validTolerance && <span role="alert">Enter 0 to 9999999 paise without leading zeros.</span>}
          <button
            className="btn"
            disabled={!validTolerance || preview.isPending || runNow.isPending || bulkBusy || review.isPending}
            onClick={() => preview.mutate(tolerancePaise)}
          >
            <Eye size={14} /> {preview.isPending ? "Previewing…" : "Dry run"}
          </button>
          <button
            className="btn"
            disabled={flowSolveMut.isPending}
            onClick={() => flowSolveMut.mutate()}
          >
            <Network size={14} /> Allocation preview
          </button>
          {!readOnly && (
            <>
              {exactPending.length > 1 && (
                <button
                  className="btn"
                  disabled={bulkBusy || review.isPending || runNow.isPending || preview.isPending || !!error}
                  onClick={() => setBatch(exactPending.slice(0, MAX_EXACT_APPROVALS))}
                >
                  <Check size={14} /> {bulkBusy ? "Posting…" : `Approve Exact (${Math.min(exactPending.length, MAX_EXACT_APPROVALS)})`}
                </button>
              )}
              <button
                className="btn"
                disabled={!validTolerance || runAsync.isPending || bulkBusy}
                onClick={() => runAsync.mutate(tolerancePaise)}
              >
                <Clock size={14} /> Run in background
              </button>
              <button
                className="btn btn-accent"
                disabled={!validTolerance || runNow.isPending || bulkBusy || preview.isPending}
                onClick={() => runNow.mutate(tolerancePaise)}
              >
                <Play size={14} /> Run now
              </button>
            </>
          )}
        </div>
      </div>

      {preview.data && (
        <Modal open onClose={preview.reset} label="Reconciliation dry run" width="min(600px, 92vw)">
          <div className="row-between">
            <h3 style={{ margin: 0 }}>Reconciliation dry run</h3>
            <span className="badge badge-neutral">No changes saved</span>
          </div>
          <p className="page-sub">
            {formatInr(preview.data.tolerancePaise)} fee tolerance · {preview.data.ambiguousCount} ambiguous matches
          </p>
          <QueueChanges name="Pending proposals" diff={preview.data.proposals} />
          <QueueChanges name="Open exceptions" diff={preview.data.exceptions} />
          {preview.data.keptClosed > 0 && (
            <p className="page-sub">Previously resolved or ignored findings kept closed · {preview.data.keptClosed}</p>
          )}
          {!readOnly && <p className="page-sub">Running the engine checks the latest evidence again and saves the results.</p>}
          <div className="row-gap" style={{ justifyContent: "flex-end", marginTop: 16 }}>
            <button className="btn" onClick={() => preview.reset()}>Close</button>
            {!readOnly && (
              <button
                className="btn btn-primary"
                disabled={runNow.isPending || bulkBusy || review.isPending}
                onClick={() => {
                  runNow.mutate(preview.data.tolerancePaise);
                  preview.reset();
                }}
              >
                <Play size={14} /> Run &amp; save
              </button>
            )}
          </div>
        </Modal>
      )}

      <Modal
        open={!readOnly && batch.length > 0}
        onClose={() => setBatch([])}
        label="Review exact matches"
        width="min(600px, 92vw)"
      >
        <h3 style={{ marginTop: 0 }}>Review {batch.length} exact matches</h3>
        <p className="page-sub">
          Only matches with zero discrepancy are included. If any proposal has changed,
          the entire batch will be cancelled.
          {exactPending.length > batch.length && ` This batch covers the first ${batch.length} of ${exactPending.length} eligible matches.`}
        </p>
        <div style={{ maxHeight: "36vh", overflowY: "auto", marginBlock: 16 }}>
          {batch.map((p) => (
            <div key={p.id} className="row-between" style={{ borderBottom: "1px solid var(--border)", paddingBlock: 10 }}>
              <div style={{ overflowWrap: "anywhere" }}>
                <strong>{p.title}</strong>
                <div className="mono" style={{ fontSize: 12, color: "var(--text-muted)" }}>
                  {p.date} · {p.evidence.join(" · ")}
                </div>
              </div>
              <span className="mono">{proposalAmount(p)}</span>
            </div>
          ))}
        </div>
        <div className="row-between">
          <strong>Total journal debits</strong>
          <strong className="mono">{formatInr(batch.reduce((sum, p) => sum + proposalDebit(p), 0n).toString())}</strong>
        </div>
        <div className="row-gap" style={{ justifyContent: "flex-end", marginTop: 20 }}>
          <button className="btn" onClick={() => setBatch([])}>Cancel</button>
          <button
            className="btn btn-primary"
            disabled={bulkBusy}
            onClick={() => {
              approveExact.mutate(batch);
              setBatch([]);
            }}
          >
            Approve &amp; post {batch.length} journals
          </button>
        </div>
      </Modal>

      {flowResult && (
        <div className="flow-strip">
          <div className="row-gap">
            <Network size={15} style={{ color: "var(--brand-accent)", flexShrink: 0 }} />
            <strong>Edmonds-Karp Max-Flow:</strong>
            {flowResult.kind === "unique" && (
              <span>
                <span className="mono">{formatInr(flowResult.totalFlowPaise ?? "0")}</span> across{" "}
                {flowResult.edges?.length ?? 0} edge(s)
              </span>
            )}
            {flowResult.kind === "ambiguous" && (
              <span style={{ color: "var(--text-muted)" }}>{flowResult.reason}</span>
            )}
            {flowResult.kind === "empty" && (
              <span style={{ color: "var(--text-muted)" }}>
                No eligible payment and invoice pairs with remaining balances.
              </span>
            )}
          </div>
          <div className="row-gap">
            <span
              className={`badge ${
                flowResult.kind === "unique"
                  ? "badge-success"
                  : flowResult.kind === "ambiguous"
                    ? "badge-warn"
                    : "badge-neutral"
              }`}
            >
              {flowResult.kind}
            </span>
            <button
              className="toast-close"
              onClick={() => setFlowResult(null)}
              aria-label="Dismiss max-flow summary"
            >
              <X size={15} />
            </button>
          </div>
        </div>
      )}

      {error ? (
        <div role="alert" className="card empty-state">
          <span>{error.message}</span>
          <button className="btn btn-sm" onClick={() => void refetch()}>Retry</button>
        </div>
      ) : isLoading ? (
        <div className="split-workbench" aria-busy="true">
          <div className="card">
            <div className="skeleton" style={{ width: "80%", height: 18, marginBottom: 12 }} />
            <div className="skeleton" style={{ width: "65%", height: 18, marginBottom: 12 }} />
            <div className="skeleton" style={{ width: "90%", height: 18 }} />
          </div>
          <div className="card">
            <div className="skeleton" style={{ width: "45%", height: 22, marginBottom: 14 }} />
            <div className="skeleton" style={{ width: "100%", height: 110 }} />
          </div>
        </div>
      ) : data.length === 0 ? (
        <div className="card empty-state">
          <span>No {filter} proposals in queue.</span>
          {!readOnly && filter === "pending" && (
            <button
              className="btn btn-sm btn-accent"
              disabled={!validTolerance || runNow.isPending || bulkBusy || preview.isPending}
              onClick={() => runNow.mutate(tolerancePaise)}
            >
              <Play size={13} /> Run now
            </button>
          )}
        </div>
      ) : (
        <div className="split-workbench">
          <div
            className="split-list"
            role="list"
            aria-label="Match proposals"
            onKeyDown={(e) => {
              if (!data.length || e.altKey || e.metaKey || e.ctrlKey) return;
              const focused = (e.target as HTMLElement).closest<HTMLElement>(".split-item");
              if (!focused) return;
              const curIdx = data.findIndex((p) => p.id === focused.dataset.proposalId);
              if (e.key === "ArrowDown" || e.key === "j") {
                e.preventDefault();
                const nextIdx = (Math.max(0, curIdx) + 1) % data.length;
                if (nextIdx >= visibleLimit) setVisibleLimit(nextIdx + 40);
                setSelectedId(data[nextIdx]!.id);
                requestAnimationFrame(() => {
                  document.querySelector<HTMLElement>(".split-item.active .split-item-select")?.focus();
                });
              } else if (e.key === "ArrowUp" || e.key === "k") {
                e.preventDefault();
                const prevIdx = (Math.max(0, curIdx) - 1 + data.length) % data.length;
                if (prevIdx >= visibleLimit) setVisibleLimit(prevIdx + 40);
                setSelectedId(data[prevIdx]!.id);
                requestAnimationFrame(() => {
                  document.querySelector<HTMLElement>(".split-item.active .split-item-select")?.focus();
                });
              }
            }}
          >
            {data.slice(0, visibleLimit).map((p) => {
              const selected = activeProposal?.id === p.id;
              return (
                <div
                  key={p.id}
                  role="listitem"
                  data-proposal-id={p.id}
                  className={`split-item ${selected ? "active" : ""}`}
                >
                  <button
                    type="button"
                    aria-pressed={selected}
                    className="split-item-select" aria-controls="proposal-details"
                    onClick={() => {
                      setSelectedId(p.id);
                      if (matchMedia("(max-width: 1080px)").matches) {
                        document.getElementById("proposal-details")?.focus();
                      }
                    }}
                  >
                    <div className="row-between" style={{ width: "100%" }}>
                      <span style={{ fontSize: 14.5, fontWeight: 600 }}>{p.title}</span>
                      <span className="mono" style={{ fontWeight: 600 }}>
                        {proposalAmount(p)}
                      </span>
                    </div>
                  </button>
                  <div className="split-item-footer">
                    <span className="mono" style={{ fontSize: 12.5, color: "var(--text-subtle)" }}>
                      {p.date} · {p.ruleId}
                    </span>
                    <div className="row-gap" style={{ gap: 6 }}>
                      <span
                        className={`badge ${
                          p.confidence === "exact"
                            ? "badge-success"
                            : p.confidence === "ambiguous"
                              ? "badge-warn"
                              : "badge-neutral"
                        }`}
                      >
                        {p.confidence}
                      </span>
                      {p.status === "pending" && !readOnly && (
                        <>
                          <button
                            type="button"
                            className="icon-action approve"
                            title={journalTotals(p.legs).balanced ? "Review approval" : "Review journal imbalance"}
                            aria-label={`Approve ${p.key}`}
                            disabled={review.isPending || bulkBusy || !journalTotals(p.legs).balanced}
                            onClick={(e) => {
                              e.stopPropagation();
                              setDecision({proposal: p, outcome: "approved"});
                            }}
                          >
                            <Check size={14} />
                          </button>
                          <button
                            type="button"
                            className="icon-action reject"
                            title="Review rejection"
                            aria-label={`Reject ${p.key}`}
                            disabled={review.isPending || bulkBusy}
                            onClick={(e) => {
                              e.stopPropagation();
                              setDecision({proposal: p, outcome: "rejected"});
                            }}
                          >
                            <X size={14} />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
            {data.length > visibleLimit && (
              <div style={{ padding: 12, textAlign: "center", borderTop: "1px solid var(--border)" }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setVisibleLimit((n) => n + 80)}
                >
                  Show more ({data.length - visibleLimit} remaining)
                </button>
              </div>
            )}
          </div>

          {activeProposal && (
            <article id="proposal-details" tabIndex={-1} className="card" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              <div className="row-between" style={{ alignItems: "flex-start" }}>
                <div>
                  <div className="row-gap">
                    <h3 style={{ margin: 0, fontSize: 17 }}>{activeProposal.title}</h3>
                    <span
                      className={`badge ${
                        activeProposal.confidence === "exact"
                          ? "badge-success"
                          : activeProposal.confidence === "ambiguous"
                            ? "badge-warn"
                            : "badge-neutral"
                      }`}
                    >
                      {activeProposal.confidence}
                    </span>
                  </div>
                  <div className="row-gap" style={{ fontSize: 12.5, color: "var(--text-subtle)", marginTop: 4 }}>
                    <CopyValue value={activeProposal.key} label="Copy proposal key" />
                    <span className="mono">{activeProposal.ruleId} v{activeProposal.ruleVersion} · {activeProposal.date}</span>
                  </div>
                </div>
                {activeProposal.status === "pending" && !readOnly && (
                  <div className="row-gap">
                    <button
                      className="btn btn-sm"
                      disabled={review.isPending || bulkBusy}
                      onClick={() =>
                        setDecision({proposal: activeProposal, outcome: "rejected"})
                      }
                    >
                      <X size={14} /> Reject
                    </button>
                    <button
                      className="btn btn-accent btn-sm"
                      disabled={review.isPending || bulkBusy || !totals.balanced}
                      onClick={() =>
                        setDecision({proposal: activeProposal, outcome: "approved"})
                      }
                    >
                      <Check size={14} /> Approve &amp; Post
                    </button>
                  </div>
                )}
              </div>

              <p style={{ margin: 0, fontSize: 14.5, color: "var(--text-muted)", lineHeight: 1.55 }}>
                {formatStoryText(activeProposal.explanation)}
              </p>

              <div className="voucher-sources">
                {activeProposal.evidence.map(ev => {
                  const source = formatEvidenceBadge(ev);
                  return <div key={ev}>
                    <span>{source.kind}</span>
                    <CopyValue value={ev} display={source.ref} label="Copy evidence reference"/>
                  </div>;
                })}
                <div>
                  <span>{activeProposal.ruleId.includes("SETTLE") ? "Fee variance" : "Difference"}</span>
                  <b>{formatInr(activeProposal.discrepancyPaise)}</b>
                </div>
              </div>
              {!totals.balanced && <p role="alert" className="journal-warning">
                Approval unavailable. Check the debit and credit amounts.
              </p>}
              <details open className="voucher">
                <summary>Journal preview · INR</summary>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
                  <thead>
                    <tr style={{ background: "var(--bg-card)", textAlign: "left", borderTop: "1px solid var(--border)" }}>
                      <th style={{ padding: "9px 14px", fontSize: 12, color: "var(--text-subtle)" }}>Account</th>
                      <th style={{ padding: "9px 14px", textAlign: "right", fontSize: 12, color: "var(--text-subtle)" }}>Debit</th>
                      <th style={{ padding: "9px 14px", textAlign: "right", fontSize: 12, color: "var(--text-subtle)" }}>Credit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeProposal.legs.map(([acc, amt], idx) => {
                      const n = BigInt(amt);
                      return (
                        <tr key={idx} style={{ borderTop: "1px solid var(--border)" }}>
                          <td style={{ padding: "9px 14px", fontWeight: 500 }}>{acc}</td>
                          <td style={{ padding: "9px 14px", textAlign: "right" }} className="mono">
                            {n > 0n ? formatInr(amt) : "—"}
                          </td>
                          <td style={{ padding: "9px 14px", textAlign: "right" }} className="mono">
                            {n < 0n ? formatInr(String(-n)) : "—"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th scope="row">Total</th>
                      <td>{formatInr(String(totals.debit))}</td>
                      <td>{formatInr(String(totals.credit))}</td>
                    </tr>
                  </tfoot>
                </table>
              </details>
            </article>
          )}
        </div>
      )}
    </>
  );
}

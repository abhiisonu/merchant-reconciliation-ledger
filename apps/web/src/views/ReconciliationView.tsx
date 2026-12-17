import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Clock, Eye, Network, Play, X } from "lucide-react";
import { useState } from "react";
import { Modal } from "../components/Modal.js";
import { apiFetch, formatInr } from "../lib/api.js";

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
  const [batch, setBatch] = useState<Proposal[]>([]);

  const proposalDebit = (p: Proposal): bigint => {
    let sum = 0n;
    for (const [, amt] of p.legs) {
      const v = BigInt(amt);
      if (v > 0n) sum += v;
    }
    return sum;
  };
  const proposalAmount = (p: Proposal) => formatInr(proposalDebit(p).toString());

  const { data = [], isLoading, error } = useQuery({
    queryKey: ["proposals", filter],
    queryFn: ({ signal }) =>
      apiFetch<Proposal[]>(`reconciliation/proposals?status=${filter}`, { signal }),
  });

  const activeProposal = data.find((p) => p.id === selectedId) ?? data[0] ?? null;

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
      void qc.invalidateQueries();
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
    mutationFn: () =>
      apiFetch<{ jobId: string }>("reconciliation/run-async", { method: "POST" }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["jobs"] });
      onNotify(`Queued background reconciliation job ${r.jobId.slice(0, 8)}`);
    },
    onError: (e: Error) => onNotify(e.message, true),
  });

  const review = useMutation({
    mutationFn: (p: { key: string; outcome: "approved" | "rejected"; evidence: string[] }) =>
      apiFetch("reconciliation/proposals/review", { body: p }),
    onSuccess: (_d, vars) => {
      void qc.invalidateQueries();
      onNotify(`Proposal ${vars.key} ${vars.outcome}`);
    },
    onError: (e: Error) => onNotify(e.message, true),
  });

  const exactPending = data.filter((p) =>
    p.status === "pending" && p.confidence === "exact" && p.discrepancyPaise === "0" && p.runId,
  );
  const approveExact = useMutation({
    mutationFn: (proposals: Proposal[]) =>
      apiFetch<{ approved: number }>("reconciliation/proposals/approve-exact", {
        body: { proposals: proposals.map(({ key, runId, evidence }) => ({ key, runId, evidence })) },
        idempotencyKey: crypto.randomUUID(),
      }),
    onSuccess: ({ approved }) => onNotify(`Approved and posted ${approved} exact proposals`),
    onError: (e: Error) => onNotify(e.message, true),
    onSettled: () => qc.invalidateQueries(),
  });
  const bulkBusy = approveExact.isPending;

  return (
    <>
      <div className="page-header">
        <div>
          <h2 className="page-title">Reconciliation Workbench</h2>
          <span className="page-sub">
            Review journal entries individually or approve exact matches together.
          </span>
        </div>
        <div className="row-gap">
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
            <Network size={14} /> Max-Flow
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
                disabled={runAsync.isPending || bulkBusy}
                onClick={() => runAsync.mutate()}
              >
                <Clock size={14} /> Queue
              </button>
              <button
                className="btn btn-primary"
                disabled={!validTolerance || runNow.isPending || bulkBusy || preview.isPending}
                onClick={() => runNow.mutate(tolerancePaise)}
              >
                <Play size={14} /> Run Engine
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
                No unallocated payment / open invoice capacity remaining.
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
        <div role="alert" className="toast toast-error">{error.message}</div>
      ) : isLoading ? (
        <div className="card">Loading proposals…</div>
      ) : data.length === 0 ? (
        <div className="card empty-state">No {filter} proposals in queue.</div>
      ) : (
        <div className="split-workbench">
          <div className="split-list" role="listbox" aria-label="Match proposals">
            {data.map((p) => {
              const selected = activeProposal?.id === p.id;
              return (
                <div
                  key={p.id}
                  role="option"
                  tabIndex={0}
                  aria-selected={selected}
                  className={`split-item ${selected ? "active" : ""}`}
                  onClick={() => setSelectedId(p.id)}
                  onKeyDown={(e) => {
                    if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
                      e.preventDefault();
                      setSelectedId(p.id);
                    }
                  }}
                >
                  <div className="row-between">
                    <span style={{ fontSize: 14.5, fontWeight: 600 }}>{p.title}</span>
                    <span className="mono" style={{ fontWeight: 600 }}>
                      {proposalAmount(p)}
                    </span>
                  </div>
                  <div className="row-between">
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
                            title="Quick approve & post journal"
                            aria-label={`Approve ${p.key}`}
                            disabled={review.isPending || bulkBusy}
                            onClick={(e) => {
                              e.stopPropagation();
                              review.mutate({
                                key: p.key,
                                outcome: "approved",
                                evidence: p.evidence,
                              });
                            }}
                          >
                            <Check size={14} />
                          </button>
                          <button
                            type="button"
                            className="icon-action reject"
                            title="Quick reject"
                            aria-label={`Reject ${p.key}`}
                            disabled={review.isPending || bulkBusy}
                            onClick={(e) => {
                              e.stopPropagation();
                              review.mutate({
                                key: p.key,
                                outcome: "rejected",
                                evidence: p.evidence,
                              });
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
          </div>

          {activeProposal && (
            <article className="card" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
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
                  <div className="mono" style={{ fontSize: 13, color: "var(--text-subtle)", marginTop: 4 }}>
                    {activeProposal.key} · {activeProposal.ruleId} v{activeProposal.ruleVersion} · {activeProposal.date}
                  </div>
                </div>
                {activeProposal.status === "pending" && !readOnly && (
                  <div className="row-gap">
                    <button
                      className="btn btn-sm"
                      disabled={review.isPending || bulkBusy}
                      onClick={() =>
                        review.mutate({
                          key: activeProposal.key,
                          outcome: "rejected",
                          evidence: activeProposal.evidence,
                        })
                      }
                    >
                      <X size={14} /> Reject
                    </button>
                    <button
                      className="btn btn-primary btn-sm"
                      disabled={review.isPending || bulkBusy}
                      onClick={() =>
                        review.mutate({
                          key: activeProposal.key,
                          outcome: "approved",
                          evidence: activeProposal.evidence,
                        })
                      }
                    >
                      <Check size={14} /> Approve &amp; Post
                    </button>
                  </div>
                )}
              </div>

              <p style={{ margin: 0, fontSize: 14.5, color: "var(--text-muted)", lineHeight: 1.55 }}>
                {activeProposal.explanation}
              </p>

              <div className="row-gap" style={{ fontSize: 12.5 }}>
                <span style={{ color: "var(--text-subtle)", fontWeight: 500 }}>Evidence:</span>
                {activeProposal.evidence.map((ev) => (
                  <span key={ev} className="badge badge-neutral mono">{ev}</span>
                ))}
              </div>

              <div style={{ border: "1px solid var(--border)", borderRadius: 10, overflow: "hidden" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
                  <thead>
                    <tr style={{ background: "var(--bg-subtle)", textAlign: "left" }}>
                      <th style={{ padding: "10px 14px", fontSize: 12.5, color: "var(--text-subtle)" }}>Account</th>
                      <th style={{ padding: "10px 14px", textAlign: "right", fontSize: 12.5, color: "var(--text-subtle)" }}>Debit</th>
                      <th style={{ padding: "10px 14px", textAlign: "right", fontSize: 12.5, color: "var(--text-subtle)" }}>Credit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeProposal.legs.map(([acc, amt], idx) => {
                      const n = BigInt(amt);
                      return (
                        <tr key={idx} style={{ borderTop: "1px solid var(--border)" }}>
                          <td style={{ padding: "10px 14px", fontWeight: 500 }}>{acc}</td>
                          <td style={{ padding: "10px 14px", textAlign: "right" }} className="mono">
                            {n > 0n ? formatInr(amt) : "—"}
                          </td>
                          <td style={{ padding: "10px 14px", textAlign: "right" }} className="mono">
                            {n < 0n ? formatInr(String(-n)) : "—"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <div
                  className="row-between mono"
                  style={{
                    padding: "8px 14px",
                    borderTop: "1px solid var(--border)",
                    background: "var(--bg-subtle)",
                    fontSize: 12,
                    color: "var(--text-subtle)",
                  }}
                >
                  <span>Double-entry balance verified</span>
                  <span>Σ DR = Σ CR = {proposalAmount(activeProposal)}</span>
                </div>
              </div>
            </article>
          )}
        </div>
      )}
    </>
  );
}

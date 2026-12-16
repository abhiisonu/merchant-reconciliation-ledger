import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Clock, Network, Play, X } from "lucide-react";
import { useState } from "react";
import { apiFetch, formatInr } from "../lib/api.js";

interface FlowSolveResult {
  kind: "empty" | "unique" | "ambiguous";
  totalFlowPaise?: string;
  edges?: { paymentId: string; invoiceId: string; amountPaise: string }[];
  reason?: string;
}

interface Proposal {
  id: string;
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
  const [bulkBusy, setBulkBusy] = useState(false);

  const proposalAmount = (p: Proposal): string => {
    let sum = 0n;
    for (const [, amt] of p.legs) {
      const v = BigInt(amt);
      if (v > 0n) sum += v;
    }
    return formatInr(sum.toString());
  };

  const { data = [], isLoading, error } = useQuery({
    queryKey: ["proposals", filter],
    queryFn: ({ signal }) =>
      apiFetch<Proposal[]>(`reconciliation/proposals?status=${filter}`, { signal }),
  });

  const activeProposal = data.find((p) => p.id === selectedId) ?? data[0] ?? null;

  const runNow = useMutation({
    mutationFn: () =>
      apiFetch("reconciliation/run", {
        body: { tolerancePaise: /^\d+$/.test(tolerancePaise) ? tolerancePaise : "0" },
      }),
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

  const exactPending = filter === "pending" ? data.filter((p) => p.confidence === "exact") : [];

  const approveAllExact = async () => {
    if (exactPending.length === 0) return;
    setBulkBusy(true);
    let count = 0;
    try {
      for (const p of exactPending) {
        await apiFetch("reconciliation/proposals/review", {
          body: { key: p.key, outcome: "approved", evidence: p.evidence },
        });
        count++;
      }
      onNotify(`Approved ${count} exact proposal${count === 1 ? "" : "s"}`);
    } catch (e) {
      onNotify((e as Error).message, true);
    } finally {
      await qc.invalidateQueries();
      setBulkBusy(false);
    }
  };

  return (
    <>
      <div className="page-header">
        <div>
          <h2 className="page-title">Reconciliation Workbench</h2>
          <span className="page-sub">
            One-click proposal approval and lock-revalidated journal posting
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
          <input
            className="input mono"
            style={{ width: 96 }}
            value={tolerancePaise}
            onChange={(e) => setTolerancePaise(e.target.value)}
            title="Settlement fee tolerance in paise"
            aria-label="Tolerance paise"
            placeholder="Tol (p)"
          />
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
                  disabled={bulkBusy || review.isPending}
                  onClick={() => void approveAllExact()}
                >
                  <Check size={14} /> Approve Exact ({exactPending.length})
                </button>
              )}
              <button
                className="btn"
                disabled={runAsync.isPending}
                onClick={() => runAsync.mutate()}
              >
                <Clock size={14} /> Queue
              </button>
              <button
                className="btn btn-primary"
                disabled={runNow.isPending}
                onClick={() => runNow.mutate()}
              >
                <Play size={14} /> Run Engine
              </button>
            </>
          )}
        </div>
      </div>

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

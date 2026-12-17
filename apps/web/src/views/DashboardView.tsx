import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpRight,
  CheckCircle2,
  FileUp,
  Play,
  ShieldCheck,
} from "lucide-react";
import { DocumentReviewButton } from "../components/DocumentReview.js";
import { Credits } from "../components/Credits.js";
import { CashflowChart } from "../components/CashflowChart.js";
import { apiFetch, formatInr } from "../lib/api.js";

interface DashboardData {
  stats: {
    evidence_count: string;
    pending_proposals: string;
    open_exceptions: string;
    invoice_count: string;
    payment_count: string;
    settlement_count: string;
    queued_jobs: string;
  };
  trialBalance: {
    account: string;
    code: string;
    accountType: string;
    debitPaise: string;
    creditPaise: string;
    netBalancePaise: string;
  }[];
  integrity: {
    healthy: boolean;
    checkedAt: string;
    checks: { name: string; passed: boolean; detail: string }[];
  };
  recentRuns: {
    id: string;
    proposalsCreated: number;
    exceptionsCreated: number;
    ambiguousCount: number;
    durationMs: number;
    createdAt: string;
  }[];
}

export default function DashboardView({
  demo,
  readOnly,
  onNavigate,
  onNotify,
}: {
  demo: boolean;
  readOnly: boolean;
  onNavigate: (tab: string) => void;
  onNotify: (msg: string, isError?: boolean) => void;
}) {
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({
    queryKey: ["dashboard"],
    queryFn: ({ signal }) => apiFetch<DashboardData>("dashboard", { signal }),
  });

  const runMutation = useMutation({
    mutationFn: () => apiFetch("reconciliation/run", { method: "POST" }),
    onSuccess: () => {
      void qc.invalidateQueries();
      onNotify("Reconciliation engine completed");
    },
    onError: (e: Error) => onNotify(e.message, true),
  });

  const bootstrapDemo = useMutation({
    mutationFn: async () => {
      const ex = await apiFetch<{ csv: string }>("example");
      await apiFetch("imports", {
        body: {
          csv: ex.csv,
          filename: "worked-example.csv",
          autoReconcile: false,
        },
        idempotencyKey: `dash-bootstrap-${Date.now()}`,
      });
      return apiFetch("reconciliation/run", { method: "POST" });
    },
    onSuccess: () => {
      void qc.invalidateQueries();
      onNotify("Synthetic dataset imported and reconciled");
    },
    onError: (e: Error) => onNotify(e.message, true),
  });

  if (isLoading) return <div className="card">Loading overview…</div>;
  if (error || !data)
    return <div className="toast toast-error">Failed to load dashboard</div>;

  const bankRow = data.trialBalance.find((r) => r.account === "Bank");
  const bankBalance = bankRow?.netBalancePaise ?? "0";
  const isEmptyWorkspace = data.stats.evidence_count === "0";

  return (
    <>
      <div className="page-header">
        <div>
          <h2 className="page-title">Financial Operations Overview</h2>
          <span className="page-sub">
            {data.stats.evidence_count} evidence records ·{" "}
            {data.stats.invoice_count} invoices · {data.stats.payment_count}{" "}
            receipts
          </span>
        </div>
        <div className="row-gap">
          {!readOnly && <DocumentReviewButton />}
          {!readOnly && (
            <button className="btn" onClick={() => onNavigate("import")}>
              <FileUp size={14} /> Import CSV
            </button>
          )}
          <button className="btn" onClick={() => onNavigate("ledger")}>
            Ledger <ArrowUpRight size={14} />
          </button>
          {!readOnly && !isEmptyWorkspace && (
            <button
              className="btn btn-primary"
              disabled={runMutation.isPending || bootstrapDemo.isPending}
              onClick={() => runMutation.mutate()}
            >
              <Play size={14} />{" "}
              {runMutation.isPending ? "Running…" : "Run Reconciliation"}
            </button>
          )}
        </div>
      </div>

      {isEmptyWorkspace && !readOnly && demo && (
        <div className="card row-between">
          <div>
            <strong>Workspace has no imported evidence yet</strong>
            <div style={{ fontSize: 13.5, color: "var(--text-muted)" }}>
              Load the synthetic Indian merchant dataset and run the
              reconciliation engine in one click.
            </div>
          </div>
          <button
            className="btn btn-primary"
            disabled={bootstrapDemo.isPending}
            onClick={() => bootstrapDemo.mutate()}
          >
            <Play size={14} />{" "}
            {bootstrapDemo.isPending ? "Loading…" : "Load Sample & Reconcile"}
          </button>
        </div>
      )}

      <section className="metric-strip" aria-label="Financial KPIs">
        <button className="metric-cell" onClick={() => onNavigate("ledger")}>
          <span className="metric-label">Settled Bank Position</span>
          <span className="metric-value mono">{formatInr(bankBalance)}</span>
          <div className="metric-foot">
            <span>{demo ? "Synthetic INR" : "INR"}</span>
            <ArrowUpRight size={14} aria-hidden="true" />
          </div>
        </button>
        <button
          className="metric-cell"
          onClick={() => onNavigate("reconciliation")}
        >
          <span className="metric-label">Pending Review</span>
          <span className="metric-value">{data.stats.pending_proposals}</span>
          <div className="metric-foot">
            <span>Match proposals</span>
            <ArrowUpRight size={14} aria-hidden="true" />
          </div>
        </button>
        <button
          className="metric-cell"
          onClick={() => onNavigate("exceptions")}
        >
          <span className="metric-label">Open Exceptions</span>
          <span className="metric-value">{data.stats.open_exceptions}</span>
          <div className="metric-foot">
            <span>Discrepancy queue</span>
            <ArrowUpRight size={14} aria-hidden="true" />
          </div>
        </button>
        <button className="metric-cell" onClick={() => onNavigate("subledger")}>
          <span className="metric-label">Bank Settlements</span>
          <span className="metric-value">{data.stats.settlement_count}</span>
          <div className="metric-foot">
            <span>{data.stats.queued_jobs} queued jobs</span>
            <ArrowUpRight size={14} aria-hidden="true" />
          </div>
        </button>
      </section>

      <Credits readOnly={readOnly} />

      <div className="bento-grid">
        <div className="card">
          <div className="row-between" style={{ marginBottom: 14 }}>
            <div>
              <strong style={{ fontSize: 15.5 }}>Trial balance</strong>
              <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
                Net debit and credit balances by account
              </div>
            </div>
            <button
              className="btn btn-sm"
              onClick={() => onNavigate("accounts")}
            >
              Chart of Accounts
            </button>
          </div>
          <CashflowChart rows={data.trialBalance} />
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <div className="card row-between">
            <div>
              <div
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  color: "var(--text-subtle)",
                  textTransform: "uppercase",
                }}
              >
                Ledger integrity
              </div>
              <div style={{ marginTop: 4, fontWeight: 600 }}>
                {data.integrity.healthy
                  ? `All ${data.integrity.checks.length} checks passing`
                  : "Invariant alert"}
              </div>
            </div>
            <div className="row-gap">
              <span
                className={`badge ${data.integrity.healthy ? "badge-success" : "badge-danger"}`}
              >
                {data.integrity.healthy && <CheckCircle2 size={12} />}{" "}
                {data.integrity.healthy ? "Verified" : "Failed"}
              </span>
              <button
                className="btn btn-sm"
                onClick={() => onNavigate("integrity")}
              >
                <ShieldCheck size={13} /> Details
              </button>
            </div>
          </div>

          <div className="card">
            <div className="row-between" style={{ marginBottom: 10 }}>
              <strong style={{ fontSize: 15 }}>Recent Engine Runs</strong>
              <span
                className="mono"
                style={{ fontSize: 12.5, color: "var(--text-subtle)" }}
              >
                {data.recentRuns.length
                  ? `Latest ${data.recentRuns.length}`
                  : ""}
              </span>
            </div>
            {data.recentRuns.length === 0 ? (
              <div className="empty-state" style={{ padding: 20 }}>
                No reconciliation runs recorded yet.
              </div>
            ) : (
              <div>
                {data.recentRuns.map((run) => (
                  <div key={run.id} className="hairline-row">
                    <div>
                      <div style={{ fontSize: 14, fontWeight: 500 }}>
                        {run.proposalsCreated} proposals ·{" "}
                        {run.exceptionsCreated} exceptions
                      </div>
                      <div
                        style={{ fontSize: 12.5, color: "var(--text-subtle)" }}
                      >
                        {new Date(run.createdAt).toLocaleString()}
                      </div>
                    </div>
                    <span className="badge badge-neutral mono">
                      {run.durationMs} ms
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

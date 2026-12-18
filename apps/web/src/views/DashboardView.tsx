import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpRight,
  ListChecks,
  CircleAlert,
  Layers,
  CheckCircle2,
  FileUp,
  Play,
  ShieldCheck,
} from "lucide-react";
import { CashflowChart } from "../components/CashflowChart.js";
import { Credits } from "../components/Credits.js";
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

function absPaise(val?: string): string {
  if (!val) return "0";
  const n = BigInt(val);
  return String(n < 0n ? -n : n);
}

export default function DashboardView({
  demo,
  readOnly,
  onNavigate,
  onNotify,
}: {
  demo: boolean;
  readOnly: boolean;
  onNavigate: (tab: string, opts?: {subtab: string}) => void;
  onNotify: (msg: string, isError?: boolean) => void;
}) {
  const qc = useQueryClient();
  const { data, isLoading, error, refetch } = useQuery({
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

  if (isLoading) {
    return (
      <div className="card" aria-busy="true">
        <div className="skeleton" style={{ width: "36%", height: 24, marginBottom: 14 }} />
        <div className="skeleton" style={{ width: "100%", height: 76, marginBottom: 14 }} />
        <div className="skeleton" style={{ width: "78%" }} />
      </div>
    );
  }
  if (error || !data) {
    return (
      <div className="card empty-state" role="alert">
        <span>Failed to load workspace overview.</span>
        <button className="btn btn-sm" onClick={() => void refetch()}>
          Retry
        </button>
      </div>
    );
  }

  const findRow = (name: string) => data.trialBalance.find((r) => r.account === name);
  const bankBalance = findRow("Bank")?.netBalancePaise ?? "0";
  const revenueCredit = absPaise(findRow("Revenue")?.netBalancePaise);
  const receivablesOpen = findRow("Receivables")?.netBalancePaise ?? "0";
  const gatewayClearing = findRow("Gateway clearing")?.netBalancePaise ?? "0";
  const isEmptyWorkspace = data.stats.evidence_count === "0";
  return (
    <>
      <div className="page-header overview-heading">
        <div>
          <span className="edition">{demo ? "Demo ledger" : "Ledger"} &nbsp; / &nbsp; INR &nbsp; / &nbsp; {new Date(data.integrity.checkedAt).toLocaleDateString("en-GB",{day:"2-digit",month:"long",year:"numeric"})}</span>
          <h2 className="page-title">Financial overview</h2>
        </div>
        {!readOnly && (
          <div className="row-gap">
            <button className="btn" onClick={() => onNavigate("import")}>
              <FileUp size={16} /> Import data
            </button>
            <button className="btn btn-accent" disabled={runMutation.isPending || bootstrapDemo.isPending}
              onClick={() => runMutation.mutate()}>
              <Play size={15} /> {runMutation.isPending ? "Running…" : "Run reconciliation"}
            </button>
          </div>
        )}
      </div>
      {isEmptyWorkspace && !readOnly && demo && (
        <div className="card row-between">
          <div>
            <strong>Workspace has no imported evidence yet</strong>
            <div style={{ fontSize: 13.5, color: "var(--text-muted)" }}>
              Load sample invoices, payments and bank records to try reconciliation.
            </div>
          </div>
          <button
            className="btn btn-accent"
            disabled={bootstrapDemo.isPending || runMutation.isPending}
            onClick={() => bootstrapDemo.mutate()}
          >
            <Play size={14} />{" "}
            {bootstrapDemo.isPending ? "Loading…" : "Load Sample & Reconcile"}
          </button>
        </div>
      )}

      <section className="statement" aria-label="Financial balances">
        {([
          ["Bank balance",bankBalance,"ledger"],
          ["Receivables",receivablesOpen,"subledger"],
          ["Gateway clearing",gatewayClearing,"ledger"],
          ["Revenue",revenueCredit,"ledger"],
        ] as const).map(([label,value,view]) => {
          const [units, fraction] = formatInr(value).split(".");
          return (
            <button key={label} onClick={() => onNavigate(view)}>
              <span>{label}<ArrowUpRight size={15}/></span>
              <strong>{units}<small>.{fraction}</small></strong>
            </button>
          );
        })}
      </section>
      <div className="operations">
        <Credits readOnly={readOnly} />
        <aside className="review-links" aria-label="Review and activity">
          <h3>Review desk</h3>
          <button onClick={() => onNavigate("reconciliation")}>
            <ListChecks size={18}/> Pending matches <strong>{data.stats.pending_proposals}</strong><ArrowUpRight size={15}/>
          </button>
          <button onClick={() => onNavigate("exceptions")}>
            <CircleAlert size={17}/> Open exceptions <strong>{data.stats.open_exceptions}</strong><ArrowUpRight size={15}/>
          </button>
          <button onClick={() => onNavigate("subledger", {subtab:"settlements"})}>
            <Layers size={17}/> Bank settlements <strong>{data.stats.settlement_count}</strong><ArrowUpRight size={15}/>
          </button>
        </aside>
      </div>
      <div className="bento-grid">
        <div className="card">
          <div className="row-between" style={{ marginBottom: 14 }}>
            <div>
              <strong style={{ fontSize: 15.5 }}>Trial balance</strong>
              <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
                Net debit and credit balances by account
              </div>
            </div>
            <button className="btn btn-sm" onClick={() => onNavigate("accounts")}>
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
                  fontSize: 11,
                  fontWeight: 650,
                  color: "var(--text-subtle)",
                  textTransform: "uppercase",
                  letterSpacing: "0.06em",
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
              <button className="btn btn-sm" onClick={() => onNavigate("integrity")}>
                <ShieldCheck size={13} /> Details
              </button>
            </div>
          </div>

          <div className="card">
            <div className="row-between" style={{ marginBottom: 10 }}>
              <strong style={{ fontSize: 15 }}>Recent reconciliations</strong>
              <span className="mono" style={{ fontSize: 12, color: "var(--text-subtle)" }}>
                {data.recentRuns.length ? `Latest ${data.recentRuns.length}` : ""}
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
                      <div style={{ fontSize: 13.5, fontWeight: 500 }}>
                        {run.proposalsCreated} proposals · {run.exceptionsCreated} exceptions
                      </div>
                      <div style={{ fontSize: 12, color: "var(--text-subtle)" }}>
                        {new Date(run.createdAt).toLocaleString()}
                      </div>
                    </div>
                    <span className="badge badge-neutral mono">{run.durationMs} ms</span>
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

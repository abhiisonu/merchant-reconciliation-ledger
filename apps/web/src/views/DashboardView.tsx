import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { invalidateKeys } from "../lib/queryKeys";
import {
  ArrowUpRight,
  ListChecks,
  RefreshCw,
  CircleAlert,
  Layers,
  CheckCircle2,
  FileUp,
  Play,
} from "lucide-react";
import { CashflowChart } from "../components/CashflowChart.js";
import { creditBalance } from "../lib/statement.js";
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
  const { data, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ["dashboard"],
    queryFn: ({ signal }) => apiFetch<DashboardData>("dashboard", { signal }),
  });

  const runMutation = useMutation({
    mutationFn: () => apiFetch("reconciliation/run", { method: "POST" }),
    onSuccess: () => {
      void invalidateKeys(qc, ["dashboard", "proposals", "exceptions"]);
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
        idempotencyKey: "dash-bootstrap-worked-example",
      });
      return apiFetch("reconciliation/run", { method: "POST" });
    },
    onSuccess: () => {
      void invalidateKeys(qc, ["dashboard", "proposals", "exceptions", "import-batches", "invoices", "payments", "trial-balance", "journals", "ledger"]);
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
  const revenueCredit = creditBalance(findRow("Revenue")?.netBalancePaise ?? "0");
  const receivablesOpen = findRow("Receivables")?.netBalancePaise ?? "0";
  const gatewayClearing = findRow("Gateway clearing")?.netBalancePaise ?? "0";
  const checked = new Date(data.integrity.checkedAt);
  const checkedAt = checked.toLocaleString("en-GB", {
    day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
    timeZone: "Asia/Kolkata", hour12: false,
  });
  const isEmptyWorkspace = data.stats.evidence_count === "0";
  return (
    <>
      <div className="page-header overview-heading">
        <div>
          <h2 className="page-title">Financial overview</h2>
          <div className="balance-note">Posted ledger balances · All dates · INR</div>
        </div>
        <div className="row-gap">
          <button className="btn" disabled={isFetching} onClick={() => {
            void refetch();
            void qc.invalidateQueries({queryKey:["credits"]});
          }}><RefreshCw size={14}/>{isFetching ? "Refreshing…" : "Refresh"}</button>
          {!readOnly && <>
            <button className="btn" onClick={() => onNavigate("import")}>
              <FileUp size={16} /> Import data
            </button>
            <button className="btn btn-accent" disabled={runMutation.isPending || bootstrapDemo.isPending}
              onClick={() => runMutation.mutate()}>
              <Play size={15} /> {runMutation.isPending ? "Running…" : "Run reconciliation"}
            </button>
          </>}
        </div>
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
          ["Bank ledger",bankBalance,"ledger"],
          ["Receivables",receivablesOpen,"subledger"],
          ["Gateway clearing",gatewayClearing,"ledger"],
          ["Net revenue",revenueCredit,"ledger"],
        ] as const).map(([label,value,view]) => {
          const [units, fraction] = formatInr(value).split(".");
          return (
            <button key={label} onClick={() => onNavigate(view)}>
              <span className="balance-label">{label}<ArrowUpRight size={15}/></span>
              <strong>{units}<small>.{fraction}</small></strong>
            </button>
          );
        })}
      </section>
      <div className={`ledger-check ${data.integrity.healthy ? "" : "check-alert"}`}>
        <button onClick={() => onNavigate("integrity")}>
          {data.integrity.healthy ? <CheckCircle2 size={15}/> : <CircleAlert size={15}/>}
          {data.integrity.healthy ? "Ledger checks passed" : "Review failed ledger checks"}
          <ArrowUpRight size={13}/>
        </button>
        <time dateTime={data.integrity.checkedAt}>Checked {checkedAt} IST</time>
      </div>
      <div className="operations">
        <Credits readOnly={readOnly} />
        <aside className="review-links" aria-label="Review and activity">
          <h3>Review queue</h3>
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
              <strong style={{ fontSize: 18, fontWeight: 600 }}>Trial balance</strong>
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
          <div className="card">
            <div className="row-between" style={{ marginBottom: 10 }}>
              <strong style={{ fontSize: 18, fontWeight: 600 }}>Recent reconciliations</strong>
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
                        {new Date(run.createdAt).toLocaleString("en-GB", {
                          dateStyle:"medium", timeStyle:"short", timeZone:"Asia/Kolkata",
                        })} IST
                      </div>
                    </div>
                    {run.ambiguousCount > 0 && <span className="badge badge-warn">{run.ambiguousCount} ambiguous</span>}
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

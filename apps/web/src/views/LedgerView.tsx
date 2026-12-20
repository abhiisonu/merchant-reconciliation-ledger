import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { invalidateKeys } from "../lib/queryKeys";
import { Download, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { Modal } from "../components/Modal.js";
import { VirtualTable } from "../components/VirtualTable.js";
import { apiFetch, formatInr } from "../lib/api.js";

const today = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date());

interface JournalDetail {
  id: string;
  source: string;
  eventType: string;
  bookedOn: string;
  createdAt: string;
  legs: { account: string; amountPaise: string }[];
}

interface JournalLine {
  journalId: string;
  source: string;
  eventType: string;
  bookedOn: string;
  account: string;
  amountPaise: string;
}

interface TrialRow {
  account: string;
  code: string;
  accountType: string;
  debitPaise: string;
  creditPaise: string;
  netBalancePaise: string;
}

export default function LedgerView({
  onNotify,
  readOnly,
}: {
  onNotify: (msg: string, isError?: boolean) => void;
  readOnly: boolean;
}) {
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [cursorStack, setCursorStack] = useState<(string | null)[]>([null]);
  const [showAdj, setShowAdj] = useState(false);
  const [adjustmentKey, setAdjustmentKey] = useState("");
  const [detailId, setDetailId] = useState<string | null>(null);
  const currentCursor = cursorStack[cursorStack.length - 1] ?? null;
  const [adj, setAdj] = useState({
    account: "Processing fees",
    counterAccount: "Bank",
    amountPaise: "",
    bookedOn: today(),
    reason: "",
  });

  const tb = useQuery({
    queryKey: ["trial-balance"],
    queryFn: ({ signal }) => apiFetch<TrialRow[]>("ledger/trial-balance", { signal }),
  });

  const accountsQuery = useQuery({
    queryKey: ["accounts"],
    queryFn: ({ signal }) => apiFetch<{ code: string; name: string }[]>("accounts", { signal }),
  });

  useEffect(() => {
    const list = accountsQuery.data;
    if (!list?.length) return;
    const names = new Set(list.map((a) => a.name));
    setAdj((cur) => {
      const nextAccount = names.has(cur.account) ? cur.account : list[0]!.name;
      const nextCounter = names.has(cur.counterAccount)
        ? cur.counterAccount
        : (list.find((a) => a.name !== nextAccount)?.name ?? list[0]!.name);
      if (nextAccount === cur.account && nextCounter === cur.counterAccount) return cur;
      return { ...cur, account: nextAccount, counterAccount: nextCounter };
    });
  }, [accountsQuery.data]);

  const journals = useQuery({
    queryKey: ["journals", search, currentCursor],
    queryFn: ({ signal }) => {
      const qs = new URLSearchParams({ limit: "50" });
      if (search.trim()) qs.set("search", search.trim());
      if (currentCursor) qs.set("cursor", currentCursor);
      return apiFetch<{ items: JournalLine[]; nextCursor: string | null; hasMore: boolean }>(
        `ledger/journals?${qs.toString()}`,
        { signal },
      );
    },
  });

  const journalDetail = useQuery({
    queryKey: ["journal-detail", detailId],
    enabled: detailId !== null,
    queryFn: ({ signal }) =>
      apiFetch<JournalDetail>(`ledger/journals/${detailId}`, { signal }),
  });

  const validAccounts = !accountsQuery.isError && !accountsQuery.isFetching && adj.account !== adj.counterAccount &&
    accountsQuery.data?.some(a => a.name === adj.account) && accountsQuery.data.some(a => a.name === adj.counterAccount);
  const validAmount = /^[1-9]\d{0,18}$/.test(adj.amountPaise) && BigInt(adj.amountPaise) <= 9223372036854775807n;
  const adjMut = useMutation({
    mutationFn: () =>
      apiFetch("adjustments", {
        body: adj,
        idempotencyKey: adjustmentKey,
      }),
    onSuccess: () => {
      void invalidateKeys(qc, ["trial-balance", "journals", "ledger", "accounts", "dashboard", "integrity", "audit-events", "audit-merkle-summary"]);
      setShowAdj(false);
      onNotify("Adjustment journal posted");
    },
    onError: (e: Error) => onNotify(e.message, true),
  });

  return (
    <>
      <div className="page-header">
        <div>
          <h2 className="page-title">Ledger and trial balance</h2>
          <span className="page-sub">
            Immutable double-entry postings in exact INR paise
          </span>
        </div>
        <div className="row-gap">
          <a className="btn" href="/api/v1/exports/ledger.csv" download="rupeetrace-ledger.csv">
            <Download size={14} /> Export CSV
          </a>
          {!readOnly && (
            <button className="btn btn-primary" onClick={() => {
              setAdjustmentKey("adj-" + crypto.getRandomValues(new Uint32Array(4)).join("-"));
              setAdj(current => ({ ...current, amountPaise: "", reason: "", bookedOn: today() }));
              setShowAdj(true);
            }}>
              <Plus size={14} /> Post Adjustment
            </button>
          )}
        </div>
      </div>

      <div className="card">
        <strong style={{ display: "block", marginBottom: 10, fontSize: 14 }}>
          Trial Balance
        </strong>
        <VirtualTable
          data={tb.data ?? []}
          loading={tb.isLoading}
          errorMessage={tb.isError ? "Could not load trial balance." : undefined}
          onRetry={() => void tb.refetch()}
          getRowKey={(r) => r.code}
          maxHeight={260}
          columns={[
            { key: "code", header: "Code", width: "90px", sortValue: (r) => r.code, render: (r) => <span className="mono">{r.code}</span> },
            { key: "account", header: "Account", width: "minmax(160px, 1fr)", sortValue: (r) => r.account, render: (r) => r.account },
            { key: "type", header: "Type", width: "100px", sortValue: (r) => r.accountType, render: (r) => <span className="badge badge-neutral">{r.accountType}</span> },
            { key: "dr", header: "Debit", width: "140px", align: "right", sortValue: (r) => BigInt(r.debitPaise), render: (r) => <span className="mono">{r.debitPaise !== "0" ? formatInr(r.debitPaise) : "—"}</span> },
            { key: "cr", header: "Credit", width: "140px", align: "right", sortValue: (r) => BigInt(r.creditPaise), render: (r) => <span className="mono">{r.creditPaise !== "0" ? formatInr(r.creditPaise) : "—"}</span> },
          ]}
        />
      </div>

      <div className="card">
        <div className="row-between" style={{ marginBottom: 10 }}>
          <strong style={{ fontSize: 14 }}>Journal Lines (Keyset Cursor Page {cursorStack.length})</strong>
          <div className="row-gap">
            <input
              className="input"
              style={{ width: 240 }}
              aria-label="Filter journals by source or account"
              placeholder="Filter by source or account…"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setCursorStack([null]);
              }}
            />
            <button
              className="btn btn-sm"
              disabled={cursorStack.length <= 1}
              onClick={() => setCursorStack((s) => s.slice(0, -1))}
            >
              Prev Page
            </button>
            <button
              className="btn btn-sm"
              disabled={!journals.data?.hasMore || !journals.data?.nextCursor}
              onClick={() => {
                const next = journals.data?.nextCursor;
                if (next) setCursorStack((s) => [...s, next]);
              }}
            >
              Next Page
            </button>
          </div>
        </div>
        <VirtualTable
          data={journals.data?.items ?? []}
          loading={journals.isLoading}
          errorMessage={journals.isError ? "Could not load journal entries." : undefined}
          onRetry={() => void journals.refetch()}
          getRowKey={(r, i) => `${r.journalId}-${r.account}-${i}`}
          maxHeight={380}
          columns={[
            {
              key: "id",
              header: "Journal",
              width: "90px",
              sortValue: (r) => BigInt(r.journalId),
              render: (r) => (
                <button
                  className="btn btn-sm mono"
                  onClick={() => setDetailId(r.journalId)}
                >
                  #{r.journalId}
                </button>
              ),
            },
            { key: "date", header: "Booked On", width: "110px", sortValue: (r) => r.bookedOn, render: (r) => <span className="mono">{r.bookedOn}</span> },
            { key: "source", header: "Source", width: "minmax(160px, 1fr)", sortValue: (r) => r.source, render: (r) => <span className="mono">{r.source}</span> },
            { key: "account", header: "Account", width: "170px", sortValue: (r) => r.account, render: (r) => r.account },
            {
              key: "amount",
              header: "Signed Movement",
              width: "150px",
              align: "right",
              sortValue: (r) => BigInt(r.amountPaise),
              render: (r) => <span className="mono">{formatInr(r.amountPaise)}</span>,
            },
          ]}
        />
      </div>

      <Modal
        open={detailId !== null}
        onClose={() => setDetailId(null)}
        label={`Journal ${detailId ?? ""}`}
      >
        <div className="row-between" style={{ marginBottom: 10 }}>
          <h3 style={{ margin: 0 }}>Journal #{detailId}</h3>
          <button className="btn btn-sm" onClick={() => setDetailId(null)}>Close</button>
        </div>
        {journalDetail.isError ? (
          <div className="row-between" role="alert">
            <span style={{ color: "var(--danger)" }}>Could not load journal legs.</span>
            <button className="btn btn-sm" onClick={() => void journalDetail.refetch()}>Retry</button>
          </div>
        ) : journalDetail.isLoading || !journalDetail.data ? (
          <div>Loading journal legs…</div>
        ) : (
          <>
            <div style={{ fontSize: 12.5, color: "var(--text-muted)", marginBottom: 10 }}>
              Source: <span className="mono">{journalDetail.data.source}</span> · Event: {journalDetail.data.eventType} · Booked: {journalDetail.data.bookedOn}
            </div>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
              <thead>
                <tr style={{ background: "var(--bg-subtle)", textAlign: "left" }}>
                  <th style={{ padding: "7px 10px" }}>Account</th>
                  <th style={{ padding: "7px 10px", textAlign: "right" }}>Debit</th>
                  <th style={{ padding: "7px 10px", textAlign: "right" }}>Credit</th>
                </tr>
              </thead>
              <tbody>
                {journalDetail.data.legs.map((l, i) => {
                  const n = BigInt(l.amountPaise);
                  return (
                    <tr key={i} style={{ borderTop: "1px solid var(--border)" }}>
                      <td style={{ padding: "7px 10px" }}>{l.account}</td>
                      <td style={{ padding: "7px 10px", textAlign: "right" }} className="mono">
                        {n > 0n ? formatInr(l.amountPaise) : "—"}
                      </td>
                      <td style={{ padding: "7px 10px", textAlign: "right" }} className="mono">
                        {n < 0n ? formatInr(String(-n)) : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </>
        )}
      </Modal>

      <Modal
        open={showAdj}
        onClose={() => { if (!adjMut.isPending) setShowAdj(false); }}
        label="Post Financial Adjustment"
        width="min(480px, 92vw)"
      >
        <h3 style={{ marginTop: 0 }}>Post Financial Adjustment</h3>
        {accountsQuery.isError ? <p role="alert">Could not load accounts. <button className="btn" onClick={() => void accountsQuery.refetch()}>Retry</button></p>
          : accountsQuery.isFetching ? <p role="status">Loading accounts…</p>
          : !validAccounts && <p role="alert">Choose two different accounts.</p>}
        <fieldset disabled={adjMut.isPending} style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}>
        <div className="form-grid" style={{ marginBottom: 12 }}>
          <label className="field">
            Debit Account
            <select className="select" value={adj.account} onChange={(e) => setAdj({ ...adj, account: e.target.value })}>
              {(accountsQuery.data ?? []).map((a) => (
                <option key={a.code} value={a.name}>
                  {a.code} · {a.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Credit Account
            <select className="select" value={adj.counterAccount} onChange={(e) => setAdj({ ...adj, counterAccount: e.target.value })}>
              {(accountsQuery.data ?? []).map((a) => (
                <option key={a.code} value={a.name}>
                  {a.code} · {a.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Amount (paise)
            <input className="input" inputMode="numeric" maxLength={19} value={adj.amountPaise} onChange={(e) => setAdj({ ...adj, amountPaise: e.target.value })} />
          </label>
          <label className="field">
            Booked On
            <input className="input" type="date" value={adj.bookedOn} onChange={(e) => setAdj({ ...adj, bookedOn: e.target.value })} />
          </label>
        </div>
        <label className="field" style={{ marginBottom: 12 }}>
          Reason
          <input className="input" maxLength={240} value={adj.reason} onChange={(e) => setAdj({ ...adj, reason: e.target.value })} placeholder="Audit-traceable reason…" />
        </label>
        </fieldset>
        {adj.amountPaise && !validAmount && <p role="alert">Enter 1 to 9223372036854775807 whole paise.</p>}
        <div className="row-gap">
          <button
            className="btn btn-primary"
            disabled={!validAccounts || !validAmount || !adj.bookedOn || adj.reason.trim().length < 5 || adjMut.isPending}
            onClick={() => adjMut.mutate()}
          >
            Post Balanced Journal
          </button>
          <button className="btn" disabled={adjMut.isPending} onClick={() => setShowAdj(false)}>Cancel</button>
        </div>
      </Modal>
    </>
  );
}

import { badgeColumn, textColumn, amountColumn } from "../components/columns.js";
import { JournalTable } from "../components/JournalTable.js";
import { CursorButtons, useCursorPage } from "../components/CursorPage.js";
import { PageHeader } from "../components/PageHeader.js";
import { todayInIndia } from "../lib/merchant.js";
import { useApiQuery } from "../lib/useApiQuery.js";
import { SelectField, TextField } from "../components/Fields.js";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { invalidateKeys } from "../lib/queryKeys";
import { Download, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { Modal } from "../components/Modal.js";
import { VirtualTable } from "../components/VirtualTable.js";
import { apiFetch } from "../lib/api.js";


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
  const [showAdj, setShowAdj] = useState(false);
  const [adjustmentKey, setAdjustmentKey] = useState("");
  const [detailId, setDetailId] = useState<string | null>(null);
  const [adj, setAdj] = useState({
    account: "Processing fees",
    counterAccount: "Bank",
    amountPaise: "",
    bookedOn: todayInIndia(),
    reason: "",
  });

  const tb = useApiQuery<TrialRow[]>(["trial-balance"], "ledger/trial-balance");

  const accountsQuery = useApiQuery<{ code: string; name: string }[]>(["accounts"], "accounts");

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

  const pagination = useCursorPage<JournalLine>("journals", "ledger/journals", search);
  const journals = pagination.query;

  const journalDetail = useApiQuery<JournalDetail>(
    ["journal-detail", detailId],
    `ledger/journals/${detailId}`,
    { enabled: detailId !== null },
  );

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
      <PageHeader
        title="Ledger and trial balance"
        description="Immutable double-entry postings in exact INR paise"
      >
        <div className="row-gap">
          <a className="btn" href="/api/v1/exports/ledger.csv" download="rupeetrace-ledger.csv">
            <Download size={14} /> Export CSV
          </a>
          {!readOnly && (
            <button className="btn btn-primary" onClick={() => {
              setAdjustmentKey("adj-" + crypto.getRandomValues(new Uint32Array(4)).join("-"));
              setAdj(current => ({ ...current, amountPaise: "", reason: "", bookedOn: todayInIndia() }));
              setShowAdj(true);
            }}>
              <Plus size={14} /> Post Adjustment
            </button>
          )}
        </div>
      </PageHeader>

      <div className="card">
        <strong style={{ display: "block", marginBottom: 10, fontSize: 14 }}>
          Trial Balance
        </strong>
        <VirtualTable
          data={tb.data ?? []}
          query={tb} errorMessage="Could not load trial balance."
          getRowKey={(r) => r.code}
          maxHeight={260}
          columns={[
            textColumn("code", "Code", "90px"),
            { key: "account", header: "Account", width: "minmax(160px, 1fr)", sortValue: (r) => r.account, render: (r) => r.account },
            badgeColumn("accountType", "Type", "100px"),
            amountColumn("debitPaise", "Debit", "140px", { hideZero: true }),
            amountColumn("creditPaise", "Credit", "140px", { hideZero: true }),
          ]}
        />
      </div>

      <div className="card">
        <div className="row-between" style={{ marginBottom: 10 }}>
          <strong style={{ fontSize: 14 }}>Journal Lines (Keyset Cursor Page {pagination.page})</strong>
          <div className="row-gap">
            <input
              className="input"
              style={{ width: 240 }}
              aria-label="Filter journals by source or account"
              placeholder="Filter by source or account…"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                pagination.reset();
              }}
            />
            <CursorButtons {...pagination} />
          </div>
        </div>
        <VirtualTable
          data={journals.data?.items ?? []}
          query={journals} errorMessage="Could not load journal entries."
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
            textColumn("bookedOn", "Booked On", "110px"),
            textColumn("source", "Source", "minmax(160px, 1fr)"),
            { key: "account", header: "Account", width: "170px", sortValue: (r) => r.account, render: (r) => r.account },
            amountColumn("amountPaise", "Signed Movement", "150px"),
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
            <JournalTable legs={journalDetail.data.legs.map(l => [l.account, l.amountPaise])} />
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
          {(["account", "counterAccount"] as const).map(field => (
            <SelectField key={field} label={field === "account" ? "Debit Account" : "Credit Account"}
              labelClassName="field" value={adj[field]}
              onValueChange={value => setAdj({ ...adj, [field]: value })}>
              {accountsQuery.data?.map(a => <option key={a.code} value={a.name}>{a.code} · {a.name}</option>)}
            </SelectField>
          ))}
          <TextField label="Amount (paise)" labelClassName="field" inputMode="numeric" maxLength={19}
            value={adj.amountPaise} onValueChange={amountPaise => setAdj({ ...adj, amountPaise })} />
          <TextField label="Booked On" labelClassName="field" type="date"
            value={adj.bookedOn} onValueChange={bookedOn => setAdj({ ...adj, bookedOn })} />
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

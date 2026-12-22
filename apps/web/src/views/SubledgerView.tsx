import { FxLedger } from "../components/FxLedger.js";
import { RazorpayCollection } from "../components/RazorpayCollection.js";
import { PaymentReturns } from "../components/PaymentReturns.js";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { invalidateKeys } from "../lib/queryKeys";
import { useEffect, useState } from "react";
import { CopyValue } from "../components/CopyButton.js";
import { Modal } from "../components/Modal.js";
import { VirtualTable } from "../components/VirtualTable.js";
import { apiFetch, formatInr } from "../lib/api.js";

interface InvoiceRow {
  id: string;
  externalId: string;
  reference: string;
  businessDate: string;
  amountPaise: string;
  allocatedPaise: string;
  remainingPaise: string;
  status: string;
}

interface PaymentRow {
  id: string;
  externalId: string;
  reference: string;
  businessDate: string;
  amountPaise: string;
  allocatedPaise: string;
  unallocatedPaise: string;
  status: string;
}

interface SettlementRow {
  id: string;
  payoutExternalId: string;
  bankExternalId: string;
  paymentExternalId: string;
  businessDate: string;
  grossPaise: string;
  feePaise: string;
  netPaise: string;
  status: string;
}

interface AllocationRow {
  id: string;
  paymentExternalId: string;
  invoiceExternalId: string;
  amountPaise: string;
  status: "active" | "reversed";
  createdAt: string;
}

export default function SubledgerView({
  onNotify,
  readOnly,
  initialSubtab,
  initialSearch,
}: {
  onNotify: (msg: string, isError?: boolean) => void;
  readOnly: boolean;
  initialSubtab?: string;
  initialSearch?: string;
}) {
  const qc = useQueryClient();
  const [collectionOpen,setCollectionOpen]=useState(false);
  const [fxOpen,setFxOpen]=useState(false);
  const [returnTarget, setReturnTarget]=useState<PaymentRow|null>(null);
  const [subtab, setSubtab] = useState<"invoices" | "payments" | "allocations" | "settlements">(
    initialSubtab === "payments" || initialSubtab === "allocations" || initialSubtab === "settlements"
      ? initialSubtab
      : "invoices",
  );
  const [search, setSearch] = useState(initialSearch ?? "");
  const [debouncedSearch, setDebouncedSearch] = useState(initialSearch ?? "");
  const [invStack, setInvStack] = useState<(string | null)[]>([null]);
  const [payStack, setPayStack] = useState<(string | null)[]>([null]);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedSearch(search), 200);
    return () => window.clearTimeout(t);
  }, [search]);

  useEffect(() => {
    if (initialSubtab === "invoices" || initialSubtab === "payments" || initialSubtab === "allocations" || initialSubtab === "settlements") {
      setSubtab(initialSubtab);
    }
    if (initialSearch !== undefined) {
      setSearch(initialSearch);
      setDebouncedSearch(initialSearch);
      setInvStack([null]);
      setPayStack([null]);
    }
  }, [initialSubtab, initialSearch]);
  const [allocTarget, setAllocTarget] = useState<PaymentRow | null>(null);
  const [allocationKey, setAllocationKey] = useState("");
  const [invoiceSearch, setInvoiceSearch] = useState("");
  const [undoTarget, setUndoTarget] = useState<AllocationRow | null>(null);
  const [undoReason, setUndoReason] = useState("");
  const [invoiceId, setInvoiceId] = useState("");
  const [allocPaise, setAllocPaise] = useState("");

  const invCursor = invStack[invStack.length - 1] ?? null;
  const payCursor = payStack[payStack.length - 1] ?? null;

  const invoices = useQuery({
    queryKey: ["invoices", debouncedSearch, invCursor],
    enabled: subtab === "invoices",
    queryFn: ({ signal }) => {
      const qs = new URLSearchParams({ limit: "50" });
      if (debouncedSearch.trim()) qs.set("search", debouncedSearch.trim());
      if (invCursor) qs.set("cursor", invCursor);
      return apiFetch<{ items: InvoiceRow[]; nextCursor: string | null; hasMore: boolean }>(
        `invoices?${qs.toString()}`,
        { signal },
      );
    },
  });

  const payments = useQuery({
    queryKey: ["payments", debouncedSearch, payCursor],
    enabled: subtab === "payments",
    queryFn: ({ signal }) => {
      const qs = new URLSearchParams({ limit: "50" });
      if (debouncedSearch.trim()) qs.set("search", debouncedSearch.trim());
      if (payCursor) qs.set("cursor", payCursor);
      return apiFetch<{ items: PaymentRow[]; nextCursor: string | null; hasMore: boolean }>(
        `payments?${qs.toString()}`,
        { signal },
      );
    },
  });

  const settlements = useQuery({
    queryKey: ["settlements"],
    enabled: subtab === "settlements",
    queryFn: ({ signal }) => apiFetch<SettlementRow[]>("settlements", { signal }),
  });

  const allocations = useQuery({
    queryKey: ["allocations"],
    enabled: subtab === "allocations",
    queryFn: ({ signal }) => apiFetch<AllocationRow[]>("allocations", { signal }),
  });

  const targets = useQuery({
    queryKey: ["invoices", "allocation-options", invoiceSearch],
    enabled: !!allocTarget,
    staleTime: 0,
    queryFn: ({ signal }) => {
      const qs = new URLSearchParams({ limit: "200", search: invoiceSearch.trim() });
      return apiFetch<{ items: InvoiceRow[]; hasMore: boolean }>(`invoices?${qs}`, { signal });
    },
  });
  const eligible = (targets.data?.items ?? []).filter(i =>
    allocTarget && i.businessDate <= allocTarget.businessDate && BigInt(i.remainingPaise) > 0n);
  const invoice = eligible.find(i => i.id === invoiceId);
  const amount = /^[1-9]\d{0,18}$/.test(allocPaise) ? BigInt(allocPaise) : 0n;
  const canAllocate = !!allocTarget && !!invoice && !targets.isError && !targets.isFetching &&
    amount > 0n && amount <= BigInt(invoice.remainingPaise) && amount <= BigInt(allocTarget.unallocatedPaise);
  const refreshAllocation = () => invalidateKeys(qc, [
    "allocations", "invoices", "payments", "trial-balance", "journals", "ledger", "dashboard", "accounts",
    "proposals", "credit", "audit-events", "workspace-legacy", "integrity", "audit-merkle-summary",
  ]);
  const unallocMut = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`allocations/${id}/unallocate`, {
        body: { reason: undoReason.trim() },
      }),
    onSuccess: () => {
      void refreshAllocation();
      setUndoTarget(null);
      onNotify("Allocation reversed and compensating journal posted");
    },
    onError: (e: Error) => onNotify(e.message, true),
  });

  const allocMut = useMutation({
    mutationFn: () =>
      apiFetch("payments/allocate", {
        body: {
          paymentId: allocTarget!.id,
          allocations: [{ invoiceId, amountPaise: allocPaise }],
        },
        idempotencyKey: allocationKey,
      }),
    onSuccess: () => {
      void refreshAllocation();
      setAllocTarget(null);
      onNotify("Payment allocated and posted to ledger");
    },
    onError: (e: Error) => onNotify(e.message, true),
  });

  return (
    <>
      <div className="page-header">
        <div>
          <h2 className="page-title">Invoices and payments</h2>
          <span className="page-sub">
            Trace payments through invoice allocations and bank settlements.
          </span>
        </div>
        <div className="segmented-control" role="tablist" aria-label="Subledger views">
          {(
            [
              ["invoices", "Invoices"],
              ["payments", "Payments"],
              ["allocations", "Allocations"],
              ["settlements", "Bank Settlements"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              role="tab"
              aria-selected={subtab === id}
              className={`segmented-btn ${subtab === id ? "active" : ""}`}
              onClick={() => setSubtab(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div style={{marginBottom:8}}><button className="btn" onClick={()=>setFxOpen(true)}>Foreign currency ledger</button></div>
      {fxOpen&&<FxLedger close={()=>setFxOpen(false)} onNotify={onNotify} readOnly={readOnly}/>}
      {subtab === "payments" && <div style={{marginBottom:12}}><button className="btn" onClick={()=>setCollectionOpen(true)}>Razorpay collection</button></div>}
      {collectionOpen && <RazorpayCollection close={()=>setCollectionOpen(false)} onNotify={onNotify} />}
      {subtab !== "settlements" && (
        <div className="row-between">
          <input
            className="input"
            style={{ maxWidth: 280 }}
            aria-label="Search external ID or reference"
            placeholder="Search external ID or reference…"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setInvStack([null]);
              setPayStack([null]);
            }}
          />
          {subtab === "invoices" && (
            <div className="row-gap">
              <button
                className="btn btn-sm"
                disabled={invStack.length <= 1}
                onClick={() => setInvStack((s) => s.slice(0, -1))}
              >
                Prev Page
              </button>
              <button
                className="btn btn-sm"
                disabled={!invoices.data?.hasMore || !invoices.data?.nextCursor}
                onClick={() => {
                  const next = invoices.data?.nextCursor;
                  if (next) setInvStack((s) => [...s, next]);
                }}
              >
                Next Page
              </button>
            </div>
          )}
          {subtab === "payments" && (
            <div className="row-gap">
              <button
                className="btn btn-sm"
                disabled={payStack.length <= 1}
                onClick={() => setPayStack((s) => s.slice(0, -1))}
              >
                Prev Page
              </button>
              <button
                className="btn btn-sm"
                disabled={!payments.data?.hasMore || !payments.data?.nextCursor}
                onClick={() => {
                  const next = payments.data?.nextCursor;
                  if (next) setPayStack((s) => [...s, next]);
                }}
              >
                Next Page
              </button>
            </div>
          )}
        </div>
      )}

      {subtab === "invoices" && (
        <VirtualTable
          data={invoices.data?.items ?? []}
          loading={invoices.isLoading}
          errorMessage={invoices.isError ? "Could not load invoices." : undefined}
          onRetry={() => void invoices.refetch()}
          getRowKey={(r) => r.id}
          emptyMessage={search ? `No invoices matching "${search}".` : "No booked invoices yet. Import CSV and approve booking proposals."}
          columns={[
            { key: "id", header: "Invoice ID", width: "145px", sortValue: (r) => r.externalId, render: (r) => <CopyValue value={r.externalId} label="Copy invoice ID" /> },
            { key: "ref", header: "Reference", width: "145px", sortValue: (r) => r.reference, render: (r) => <CopyValue value={r.reference} label="Copy reference" /> },
            { key: "date", header: "Date", width: "110px", sortValue: (r) => r.businessDate, render: (r) => <span className="mono">{r.businessDate}</span> },
            { key: "amt", header: "Amount", width: "130px", align: "right", sortValue: (r) => BigInt(r.amountPaise), render: (r) => <span className="mono">{formatInr(r.amountPaise)}</span> },
            { key: "rem", header: "Remaining", width: "130px", align: "right", sortValue: (r) => BigInt(r.remainingPaise), render: (r) => <span className="mono">{formatInr(r.remainingPaise)}</span> },
            { key: "status", header: "Status", width: "120px", sortValue: (r) => r.status, render: (r) => <span className="badge badge-neutral">{r.status}</span> },
          ]}
        />
      )}

      {subtab === "payments" && (
        <VirtualTable
          data={payments.data?.items ?? []}
          loading={payments.isLoading}
          errorMessage={payments.isError ? "Could not load payments." : undefined}
          onRetry={() => void payments.refetch()}
          getRowKey={(r) => r.id}
          emptyMessage={search ? `No payments matching "${search}".` : "No booked payments yet."}
          columns={[
            { key: "id", header: "Payment ID", width: "145px", sortValue: (r) => r.externalId, render: (r) => <CopyValue value={r.externalId} label="Copy payment ID" /> },
            { key: "ref", header: "Reference", width: "145px", sortValue: (r) => r.reference, render: (r) => <CopyValue value={r.reference} label="Copy reference" /> },
            { key: "date", header: "Date", width: "110px", sortValue: (r) => r.businessDate, render: (r) => <span className="mono">{r.businessDate}</span> },
            { key: "amt", header: "Amount", width: "130px", align: "right", sortValue: (r) => BigInt(r.amountPaise), render: (r) => <span className="mono">{formatInr(r.amountPaise)}</span> },
            { key: "status", header: "Status", width: "140px", sortValue: (r) => r.status, render: (r) => <span className="badge badge-neutral">{r.status}</span> },
            ...(__WORKSPACE_MODULES__.returns ? [{ key: "returns", header: "Returns", width: "120px", render:(r: PaymentRow)=><button className="btn btn-sm" onClick={()=>setReturnTarget(r)}>View returns</button> }] : []),
            { key: "unalloc", header: "Unallocated", width: "130px", align: "right", sortValue: (r) => BigInt(r.unallocatedPaise), render: (r) => <span className="mono">{formatInr(r.unallocatedPaise)}</span> },
            {
              key: "act",
              header: "Action",
              width: "120px",
              align: "right",
              render: (r) =>
                BigInt(r.unallocatedPaise) > 0n && !readOnly ? (
                  <button
                    className="btn btn-sm"
                    onClick={() => {
                      setAllocTarget(r);
                      setAllocPaise(r.unallocatedPaise);
                      setInvoiceSearch("");
                      setInvoiceId("");
                      setAllocationKey("alloc-" + crypto.getRandomValues(new Uint32Array(4)).join("-"));
                    }}
                  >
                    Allocate
                  </button>
                ) : (
                  <span className={r.status === "settled" ? "badge badge-success" : "badge badge-neutral"}>{r.status}</span>
                ),
            },
          ]}
        />
      )}

      {returnTarget&&<PaymentReturns payment={payments.data?.items.find(p=>p.id===returnTarget.id)??returnTarget} readOnly={readOnly} close={()=>setReturnTarget(null)}/>}
      {subtab === "allocations" && (
        <VirtualTable
          data={(allocations.data ?? []).filter((r) => {
            const q = search.trim().toLowerCase();
            if (!q) return true;
            return (
              r.paymentExternalId.toLowerCase().includes(q) ||
              r.invoiceExternalId.toLowerCase().includes(q) ||
              r.status.toLowerCase().includes(q)
            );
          })}
          loading={allocations.isLoading}
          errorMessage={allocations.isError ? "Could not load allocations." : undefined}
          onRetry={() => void allocations.refetch()}
          getRowKey={(r) => r.id}
          emptyMessage="No allocations recorded yet."
          columns={[
            { key: "pay", header: "Payment", width: "130px", render: (r) => <span className="mono">{r.paymentExternalId}</span> },
            { key: "inv", header: "Invoice", width: "130px", render: (r) => <span className="mono">{r.invoiceExternalId}</span> },
            { key: "amt", header: "Allocated", width: "130px", align: "right", render: (r) => <span className="mono">{formatInr(r.amountPaise)}</span> },
            { key: "status", header: "Status", width: "110px", render: (r) => <span className={`badge ${r.status === "active" ? "badge-success" : "badge-neutral"}`}>{r.status}</span> },
            {
              key: "act",
              header: "Action",
              width: "130px",
              align: "right",
              render: (r) =>
                r.status === "active" && !readOnly ? (
                  <button
                    className="btn btn-sm"
                    disabled={unallocMut.isPending}
                    onClick={() => { setUndoTarget(r); setUndoReason(""); }}
                  >
                    Unallocate
                  </button>
                ) : (
                  "—"
                ),
            },
          ]}
        />
      )}

      {subtab === "settlements" && (
        <VirtualTable
          data={settlements.data ?? []}
          loading={settlements.isLoading}
          errorMessage={settlements.isError ? "Could not load settlements." : undefined}
          onRetry={() => void settlements.refetch()}
          getRowKey={(r) => `${r.payoutExternalId}:${r.bankExternalId}`}
          emptyMessage="No verified bank settlements recorded yet."
          columns={[
            { key: "payout", header: "Payout ID", width: "130px", render: (r) => <span className="mono">{r.payoutExternalId}</span> },
            { key: "bank", header: "Bank Entry", width: "130px", render: (r) => <span className="mono">{r.bankExternalId}</span> },
            { key: "pay", header: "Payment", width: "130px", render: (r) => <span className="mono">{r.paymentExternalId}</span> },
            { key: "gross", header: "Gross", width: "120px", align: "right", render: (r) => <span className="mono">{formatInr(r.grossPaise)}</span> },
            { key: "fee", header: "Fee", width: "100px", align: "right", render: (r) => <span className="mono">{formatInr(r.feePaise)}</span> },
            { key: "net", header: "Net", width: "120px", align: "right", render: (r) => <span className="mono">{formatInr(r.netPaise)}</span> },
            { key: "status", header: "Status", width: "110px", render: (r) => r.status },
          ]}
        />
      )}

      {undoTarget && <Modal open label="Reverse allocation" onClose={() => { if (!unallocMut.isPending) setUndoTarget(null); }}>
        <h3>Reverse allocation?</h3>
        <p>Post a compensating journal for {formatInr(undoTarget.amountPaise)} from payment {undoTarget.paymentExternalId} to invoice {undoTarget.invoiceExternalId}.</p>
        <label className="field">Reason for reversal
          <input className="input" maxLength={200} value={undoReason} disabled={unallocMut.isPending}
            onChange={e => setUndoReason(e.target.value)} />
        </label>
        <div className="row-gap" style={{ marginTop: 12 }}>
          <button className="btn" disabled={unallocMut.isPending} onClick={() => setUndoTarget(null)}>Cancel</button>
          <button className="btn btn-danger" disabled={undoReason.trim().length < 3 || unallocMut.isPending}
            onClick={() => unallocMut.mutate(undoTarget.id)}>Confirm reversal</button>
        </div>
      </Modal>}
      <Modal
        open={allocTarget !== null}
        onClose={() => { if (!allocMut.isPending) setAllocTarget(null); }}
        label="Allocate Payment"
        width="min(460px, 92vw)"
      >
        {allocTarget && (
          <>
            <h3 style={{ marginTop: 0 }}>Allocate Payment {allocTarget.externalId}</h3>
            <p style={{ fontSize: 13, color: "var(--text-muted)" }}>
              Unallocated balance: <strong className="mono">{formatInr(allocTarget.unallocatedPaise)}</strong>
            </p>
            <label className="field" style={{ marginBottom: 10 }}>
              Search invoices by ID or reference
              <input className="input" value={invoiceSearch} maxLength={100} disabled={allocMut.isPending}
                onChange={e => { setInvoiceSearch(e.target.value); setInvoiceId(""); }} />
            </label>
            {targets.isError ? <p role="alert">Could not load invoices. <button className="btn btn-sm" onClick={() => void targets.refetch()}>Retry</button></p>
              : targets.isFetching ? <p role="status">Loading invoices…</p>
              : targets.data?.hasMore ? <p role="status">Showing eligible invoices among the first 200 results. Narrow the search to find more.</p>
              : !eligible.length && <p role="status">No matching open invoices dated on or before {allocTarget.businessDate}.</p>}
            <label className="field" style={{ marginBottom: 10 }}>
              Target Invoice
              <select className="select" disabled={targets.isError || targets.isFetching || allocMut.isPending}
                value={invoice?.id ?? ""} onChange={(e) => setInvoiceId(e.target.value)}>
                <option value="">Select open invoice…</option>
                {eligible
                  .map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.externalId} (Remaining {formatInr(i.remainingPaise)})
                    </option>
                  ))}
              </select>
            </label>
            <label className="field" style={{ marginBottom: 14 }}>
              Allocation Amount (paise)
              <input className="input" inputMode="numeric" maxLength={19} disabled={allocMut.isPending}
                value={allocPaise} onChange={(e) => setAllocPaise(e.target.value)} />
            </label>
            {invoice && !canAllocate && !targets.isFetching && !targets.isError &&
              <p role="alert">Enter a positive whole number of paise within both balances.</p>}
            <div className="row-gap">
              <button
                className="btn btn-primary"
                disabled={!canAllocate || allocMut.isPending}
                onClick={() => allocMut.mutate()}
              >
                Confirm Allocation
              </button>
              <button className="btn" disabled={allocMut.isPending} onClick={() => setAllocTarget(null)}>Cancel</button>
            </div>
          </>
        )}
      </Modal>
    </>
  );
}

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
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
}: {
  onNotify: (msg: string, isError?: boolean) => void;
  readOnly: boolean;
}) {
  const qc = useQueryClient();
  const [subtab, setSubtab] = useState<"invoices" | "payments" | "allocations" | "settlements">("invoices");
  const [search, setSearch] = useState("");
  const [invStack, setInvStack] = useState<(string | null)[]>([null]);
  const [payStack, setPayStack] = useState<(string | null)[]>([null]);
  const [allocTarget, setAllocTarget] = useState<PaymentRow | null>(null);
  const [invoiceId, setInvoiceId] = useState("");
  const [allocPaise, setAllocPaise] = useState("");

  const invCursor = invStack[invStack.length - 1] ?? null;
  const payCursor = payStack[payStack.length - 1] ?? null;

  const invoices = useQuery({
    queryKey: ["invoices", search, invCursor],
    queryFn: ({ signal }) => {
      const qs = new URLSearchParams({ limit: "50" });
      if (search.trim()) qs.set("search", search.trim());
      if (invCursor) qs.set("cursor", invCursor);
      return apiFetch<{ items: InvoiceRow[]; nextCursor: string | null; hasMore: boolean }>(
        `invoices?${qs.toString()}`,
        { signal },
      );
    },
  });

  const payments = useQuery({
    queryKey: ["payments", search, payCursor],
    queryFn: ({ signal }) => {
      const qs = new URLSearchParams({ limit: "50" });
      if (search.trim()) qs.set("search", search.trim());
      if (payCursor) qs.set("cursor", payCursor);
      return apiFetch<{ items: PaymentRow[]; nextCursor: string | null; hasMore: boolean }>(
        `payments?${qs.toString()}`,
        { signal },
      );
    },
  });

  const settlements = useQuery({
    queryKey: ["settlements"],
    queryFn: ({ signal }) => apiFetch<SettlementRow[]>("settlements", { signal }),
  });

  const allocations = useQuery({
    queryKey: ["allocations"],
    queryFn: ({ signal }) => apiFetch<AllocationRow[]>("allocations", { signal }),
  });

  const unallocMut = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`allocations/${id}/unallocate`, {
        body: { reason: "Operator unallocation from Subledger" },
      }),
    onSuccess: () => {
      void qc.invalidateQueries();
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
        idempotencyKey: `alloc-${allocTarget!.id}-${invoiceId}-${allocPaise}`,
      }),
    onSuccess: () => {
      void qc.invalidateQueries();
      setAllocTarget(null);
      onNotify("Payment allocated and posted to ledger");
    },
    onError: (e: Error) => onNotify(e.message, true),
  });

  return (
    <>
      <div className="page-header">
        <div>
          <h2 className="page-title">Invoices, Payments &amp; Settlements</h2>
          <span className="page-sub">
            Authoritative sub-ledger balances &amp; deterministic allocation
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

      {subtab !== "settlements" && (
        <div className="row-between">
          <input
            className="input"
            style={{ maxWidth: 280 }}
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
          emptyMessage="No booked invoices yet. Import CSV and approve booking proposals."
          columns={[
            { key: "id", header: "Invoice ID", width: "130px", render: (r) => <span className="mono">{r.externalId}</span> },
            { key: "ref", header: "Reference", width: "130px", render: (r) => <span className="mono">{r.reference}</span> },
            { key: "date", header: "Date", width: "110px", render: (r) => <span className="mono">{r.businessDate}</span> },
            { key: "amt", header: "Amount", width: "130px", align: "right", render: (r) => <span className="mono">{formatInr(r.amountPaise)}</span> },
            { key: "rem", header: "Remaining", width: "130px", align: "right", render: (r) => <span className="mono">{formatInr(r.remainingPaise)}</span> },
            { key: "status", header: "Status", width: "120px", render: (r) => <span className="badge badge-neutral">{r.status}</span> },
          ]}
        />
      )}

      {subtab === "payments" && (
        <VirtualTable
          data={payments.data?.items ?? []}
          emptyMessage="No booked payments yet."
          columns={[
            { key: "id", header: "Payment ID", width: "130px", render: (r) => <span className="mono">{r.externalId}</span> },
            { key: "ref", header: "Reference", width: "130px", render: (r) => <span className="mono">{r.reference}</span> },
            { key: "date", header: "Date", width: "110px", render: (r) => <span className="mono">{r.businessDate}</span> },
            { key: "amt", header: "Amount", width: "130px", align: "right", render: (r) => <span className="mono">{formatInr(r.amountPaise)}</span> },
            { key: "status", header: "Status", width: "140px", render: (r) => <span className="badge badge-neutral">{r.status}</span> },
            { key: "unalloc", header: "Unallocated", width: "130px", align: "right", render: (r) => <span className="mono">{formatInr(r.unallocatedPaise)}</span> },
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
                      const firstOpen = (invoices.data?.items ?? []).find((i) => BigInt(i.remainingPaise) > 0n);
                      setInvoiceId(firstOpen?.id ?? "");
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

      {subtab === "allocations" && (
        <VirtualTable
          data={allocations.data ?? []}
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
                    onClick={() => unallocMut.mutate(r.id)}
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
          emptyMessage="No verified bank settlements recorded yet."
          columns={[
            { key: "payout", header: "Payout ID", width: "130px", render: (r) => <span className="mono">{r.payoutExternalId}</span> },
            { key: "bank", header: "Bank Entry", width: "130px", render: (r) => <span className="mono">{r.bankExternalId}</span> },
            { key: "pay", header: "Payment", width: "130px", render: (r) => <span className="mono">{r.paymentExternalId}</span> },
            { key: "gross", header: "Gross", width: "120px", align: "right", render: (r) => <span className="mono">{formatInr(r.grossPaise)}</span> },
            { key: "fee", header: "Fee", width: "100px", align: "right", render: (r) => <span className="mono">{formatInr(r.feePaise)}</span> },
            { key: "net", header: "Net", width: "120px", align: "right", render: (r) => <span className="mono">{formatInr(r.netPaise)}</span> },
          ]}
        />
      )}

      <Modal
        open={allocTarget !== null}
        onClose={() => setAllocTarget(null)}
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
              Target Invoice
              <select className="select" value={invoiceId} onChange={(e) => setInvoiceId(e.target.value)}>
                <option value="">Select open invoice…</option>
                {(invoices.data?.items ?? [])
                  .filter((i) => BigInt(i.remainingPaise) > 0n)
                  .map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.externalId} (Remaining {formatInr(i.remainingPaise)})
                    </option>
                  ))}
              </select>
            </label>
            <label className="field" style={{ marginBottom: 14 }}>
              Allocation Amount (paise)
              <input className="input" value={allocPaise} onChange={(e) => setAllocPaise(e.target.value)} />
            </label>
            <div className="row-gap">
              <button
                className="btn btn-primary"
                disabled={!invoiceId || !allocPaise || allocMut.isPending}
                onClick={() => allocMut.mutate()}
              >
                Confirm Allocation
              </button>
              <button className="btn" onClick={() => setAllocTarget(null)}>Cancel</button>
            </div>
          </>
        )}
      </Modal>
    </>
  );
}

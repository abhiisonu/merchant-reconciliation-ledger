import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { invalidateKeys } from "../lib/queryKeys";
import { RotateCcw } from "lucide-react";
import { useState } from "react";
import { CopyValue } from "../components/CopyButton.js";
import { VirtualTable } from "../components/VirtualTable.js";
import { apiFetch } from "../lib/api.js";

interface AuditRow {
  id: string;
  key: string;
  outcome: string;
  actor: string;
  createdAt: string;
  chainIndex?: string;
  lamportTs?: string;
  prevHash?: string;
  entryHash?: string;
  detail: Record<string, unknown>;
}

interface WorkspaceAudit {
  audit: {
    key: string;
    outcome: string;
    actor: string;
    created_at: string;
    detail: { title: string; evidence: string[] };
  }[];
}

export default function AuditView({
  onNotify,
  readOnly,
}: {
  onNotify: (msg: string, isError?: boolean) => void;
  readOnly: boolean;
}) {
  const qc = useQueryClient();
  const [reverseKey, setReverseKey] = useState("");
  const [reason, setReason] = useState("");

  const auditEvents = useQuery({
    queryKey: ["audit-events"],
    queryFn: ({ signal }) => apiFetch<AuditRow[]>("audit", { signal }),
  });

  const ws = useQuery({
    queryKey: ["workspace-legacy"],
    queryFn: ({ signal }) => apiFetch<WorkspaceAudit>("workspace", { signal }),
  });

  const reverseMut = useMutation({
    mutationFn: (key: string) => apiFetch("reverse", { body: { key, reason } }),
    onSuccess: () => {
      void invalidateKeys(qc, ["audit-events", "audit", "audit-merkle-summary", "audit-merkle-proof", "workspace-legacy", "workspace", "trial-balance", "journals", "ledger", "dashboard", "proposals",
        "invoices", "payments", "allocations", "settlements", "credit", "credits", "accounts", "integrity", "exceptions"]);
      setReverseKey("");
      setReason("");
      onNotify("Compensating reversal journal posted");
    },
    onError: (e: Error) => onNotify(e.message, true),
  });

  const reversible = (ws.data?.audit ?? []).filter(
    (a) =>
      a.outcome === "approved" &&
      !a.key.startsWith("allocate") && !a.key.startsWith("reverse/") &&
      !(ws.data?.audit ?? []).some((b) => b.key === `reverse/${a.key}`),
  );

  const selected = reversible.find(entry => entry.key === reverseKey);
  const selectedKey = selected?.key;

  return (
    <>
      <div className="page-header">
        <div>
          <h2 className="page-title">Audit history</h2>
          <span className="page-sub">
            Reverse bookings and settlements here. Reverse allocations in the subledger.
          </span>
        </div>
      </div>

      {!readOnly && (
        <div className="card">
          <strong style={{ display: "block", marginBottom: 10, fontSize: 14 }}>
            Post Compensating Reversal
          </strong>
          {ws.isError && <p role="alert">Could not load approved events. <button className="btn" onClick={() => void ws.refetch()}>Retry</button></p>}
          {selected && <p className="mono">{selected.detail.evidence.join(" · ")}</p>}
          <div className="form-grid" style={{ alignItems: "end" }}>
            <label className="field">
              Approved Event
              <select
                className="select"
                value={selectedKey ?? ""}
                disabled={ws.isError || ws.isFetching || reverseMut.isPending}
                onChange={(e) => { setReverseKey(e.target.value); setReason(""); }}
              >
                <option value="">{ws.isFetching ? "Loading events…" : reversible.length ? "Select an approved event" : "No reversible events"}</option>
                {reversible.map((a) => (
                    <option key={a.key} value={a.key}>
                      {a.key} — {a.detail.title}
                    </option>
                  ))}
              </select>
            </label>
            <label className="field">
              Reversal Reason
              <input
                className="input"
                value={reason}
                disabled={!selectedKey || reverseMut.isPending}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Reason (min 3 chars)…"
              />
            </label>
            <button
              className="btn btn-danger"
              disabled={!selectedKey || ws.isFetching || ws.isError || reason.trim().length < 3 || reverseMut.isPending}
              onClick={() => {
                if (selectedKey) reverseMut.mutate(selectedKey);
              }}
            >
              <RotateCcw size={14} /> Post Reversal
            </button>
          </div>
        </div>
      )}

      <VirtualTable
        data={auditEvents.data ?? []}
        loading={auditEvents.isLoading}
        errorMessage={auditEvents.isError ? "Failed to load audit events." : undefined}
        onRetry={() => void auditEvents.refetch()}
        getRowKey={(r) => r.id}
        emptyMessage="No audit events recorded yet."
        columns={[
          { key: "time", header: "Recorded At", width: "165px", sortValue: (r) => r.createdAt, render: (r) => <span className="mono">{new Date(r.createdAt).toLocaleString()}</span> },
          { key: "actor", header: "Actor", width: "100px", sortValue: (r) => r.actor, render: (r) => r.actor },
          { key: "action", header: "Action", width: "155px", sortValue: (r) => r.outcome, render: (r) => <span className="badge badge-neutral">{r.outcome}</span> },
          { key: "entity", header: "Entity", width: "175px", sortValue: (r) => r.key, render: (r) => <CopyValue value={r.key} label="Copy audit entity" /> },
          {
            key: "detail",
            header: "Detail",
            width: "minmax(180px, 1fr)",
            render: (r) => {
              const json = JSON.stringify(r.detail);
              return (
                <span className="mono" title={json}>
                  {json}
                </span>
              );
            },
          },
        ]}
      />

    </>
  );
}

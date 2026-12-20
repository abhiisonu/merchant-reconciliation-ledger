import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { invalidateKeys } from "../lib/queryKeys";
import { useState } from "react";
import { CopyValue } from "../components/CopyButton.js";
import { CreditTrace } from "../components/Credits.js";
import { Modal } from "../components/Modal.js";
import { VirtualTable } from "../components/VirtualTable.js";
import { apiFetch } from "../lib/api.js";

interface ExceptionRow {
  id: string;
  record: string;
  kind: string;
  category: string;
  reason: string;
  status: "open" | "resolved" | "ignored";
  resolutionNote: string | null;
  createdAt: string;
}

export default function ExceptionsView({
  onNotify,
  readOnly,
}: {
  onNotify: (msg: string, isError?: boolean) => void;
  readOnly: boolean;
}) {
  const qc = useQueryClient();
  const [statusFilter, setStatusFilter] = useState("open");
  const [selected, setSelected] = useState<ExceptionRow | null>(null);
  const [credit, openCredit] = useState("");
  const [note, setNote] = useState("");

  const {
    data = [],
    isLoading,
    isError,
    refetch,
  } = useQuery({
    queryKey: ["exceptions", statusFilter],
    queryFn: ({ signal }) =>
      apiFetch<ExceptionRow[]>(
        `reconciliation/exceptions?status=${statusFilter}`,
        { signal },
      ),
  });

  const resolveMut = useMutation({
    mutationFn: (vars: {
      id: string;
      status: "resolved" | "ignored";
      note: string;
    }) =>
      apiFetch(`reconciliation/exceptions/${vars.id}/resolve`, {
        body: { status: vars.status, note: vars.note },
      }),
    onSuccess: () => {
      void invalidateKeys(qc, ["exceptions", "dashboard", "credit", "credits", "audit-events", "audit-merkle-summary"]);
      setSelected(null);
      setNote("");
      onNotify("Exception updated");
    },
    onError: (e: Error) => onNotify(e.message, true),
  });

  return (
    <>
      <div className="page-header">
        <div>
          <h2 className="page-title">Exceptions</h2>
          <span className="page-sub">
            Unmatched, ambiguous, or conflicting financial evidence
          </span>
        </div>
        <div
          className="segmented-control"
          role="tablist"
          aria-label="Filter exceptions"
        >
          {(["open", "resolved", "ignored"] as const).map((status) => (
            <button
              key={status}
              role="tab"
              aria-selected={statusFilter === status}
              className={`segmented-btn ${statusFilter === status ? "active" : ""}`}
              onClick={() => setStatusFilter(status)}
            >
              {status[0]!.toUpperCase() + status.slice(1)}
            </button>
          ))}
        </div>
      </div>

      <VirtualTable
        data={data}
        loading={isLoading}
        errorMessage={isError ? "Could not load exceptions." : undefined}
        onRetry={() => void refetch()}
        getRowKey={(r) => r.id}
        emptyMessage={`No ${statusFilter} exceptions.`}
        columns={[
          {
            key: "record",
            header: "Record",
            width: "225px",
            sortValue: (r) => r.record,
            render: (r) => <CopyValue value={r.record} label="Copy record ID" />,
          },
          {
            key: "kind",
            header: "Kind",
            width: "95px",
            sortValue: (r) => r.kind,
            render: (r) => (
              <span className="badge badge-neutral">{r.kind}</span>
            ),
          },
          {
            key: "category",
            header: "Category",
            width: "175px",
            sortValue: (r) => r.category,
            render: (r) => <span>{r.category.replaceAll("_", " ")}</span>,
          },
          {
            key: "reason",
            header: "Reason",
            width: "minmax(220px, 1fr)",
            render: (r) => <span title={r.reason}>{r.reason}</span>,
          },
          {
            key: "action",
            header: "Action",
            width: "200px",
            align: "right",
            render: (r) => (
              <div className="row-gap">
              {r.kind === "bank" && (
                <button
                  className="btn btn-sm"
                  onClick={() => openCredit(r.record)}
                >
                  Investigate
                </button>
              )}
              {r.status === "open" && !readOnly && (r.kind !== "bank" || r.category === "rejected_settlement") ? (
                <button className="btn btn-sm" onClick={() => { setNote(""); setSelected(r); }}>
                  Resolve
                </button>
              ) : r.kind !== "bank" && (
                <span className={`badge ${r.status === "resolved" ? "badge-success" : "badge-neutral"}`}>
                  {r.status}
                </span>
              )}
              </div>
            ),
          },
        ]}
      />

      {credit && (
        <CreditTrace
          id={credit}
          readOnly={readOnly}
          close={() => openCredit("")}
        />
      )}
      <Modal
        open={selected !== null}
        onClose={() => { if (!resolveMut.isPending) setSelected(null); }}
        label="Resolve exception"
        width="min(460px, 92vw)"
      >
        {selected && (
          <>
            <h3 style={{ marginTop: 0 }}>
              Resolve Exception: {selected.record}
            </h3>
            <p style={{ fontSize: 13, color: "var(--text-muted)" }}>
              {selected.reason}
            </p>
            <label className="field" style={{ marginBottom: 12 }}>
              Resolution note
              <textarea
                className="textarea"
                rows={3}
                value={note}
                maxLength={300}
                disabled={resolveMut.isPending}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Document investigation outcome…"
              />
            </label>
            <div className="row-gap">
              <button
                className="btn btn-primary"
                disabled={note.trim().length < 2 || resolveMut.isPending}
                onClick={() =>
                  resolveMut.mutate({
                    id: selected.id,
                    status: "resolved",
                    note,
                  })
                }
              >
                Mark Resolved
              </button>
              <button
                className="btn"
                disabled={note.trim().length < 2 || resolveMut.isPending}
                onClick={() =>
                  resolveMut.mutate({
                    id: selected.id,
                    status: "ignored",
                    note,
                  })
                }
              >
                Ignore
              </button>
              <button className="btn" disabled={resolveMut.isPending} onClick={() => setSelected(null)}>
                Cancel
              </button>
            </div>
          </>
        )}
      </Modal>
    </>
  );
}

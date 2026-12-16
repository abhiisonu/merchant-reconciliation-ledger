import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { VirtualTable } from "../components/VirtualTable.js";
import { apiFetch } from "../lib/api.js";

interface JobRow {
  id: string;
  jobType: string;
  status: string;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export default function JobsView({
  onNotify,
  readOnly,
}: {
  onNotify: (msg: string, isError?: boolean) => void;
  readOnly: boolean;
}) {
  const qc = useQueryClient();
  const { data = [], isLoading } = useQuery({
    queryKey: ["jobs"],
    queryFn: ({ signal }) => apiFetch<JobRow[]>("jobs", { signal }),
    refetchInterval: 5000,
  });

  const retryMut = useMutation({
    mutationFn: (id: string) => apiFetch(`jobs/${id}/retry`, { method: "POST" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["jobs"] });
      onNotify("Dead-letter job requeued");
    },
    onError: (e: Error) => onNotify(e.message, true),
  });

  return (
    <>
      <div className="page-header">
        <div>
          <h2 className="page-title">Background Job Monitor</h2>
          <span className="page-sub">
            PostgreSQL-backed queue (FOR UPDATE SKIP LOCKED) with dead-letter recovery
          </span>
        </div>
        <button className="btn" onClick={() => void qc.invalidateQueries({ queryKey: ["jobs"] })}>
          <RefreshCw size={14} /> Refresh
        </button>
      </div>

      {isLoading ? (
        <div className="card">Loading jobs…</div>
      ) : (
        <VirtualTable
          data={data}
          emptyMessage="No background jobs queued yet."
          columns={[
            { key: "type", header: "Job Type", width: "170px", render: (r) => <span className="mono">{r.jobType}</span> },
            {
              key: "status",
              header: "Status",
              width: "120px",
              render: (r) => (
                <span
                  className={`badge ${
                    r.status === "completed"
                      ? "badge-success"
                      : r.status === "dead_letter"
                        ? "badge-danger"
                        : "badge-warn"
                  }`}
                >
                  {r.status}
                </span>
              ),
            },
            { key: "att", header: "Attempts", width: "100px", render: (r) => `${r.attempts}/${r.maxAttempts}` },
            { key: "err", header: "Last Error", width: "minmax(180px, 1fr)", render: (r) => r.lastError ?? "—" },
            {
              key: "act",
              header: "Action",
              width: "110px",
              align: "right",
              render: (r) =>
                r.status === "dead_letter" && !readOnly ? (
                  <button className="btn btn-sm" onClick={() => retryMut.mutate(r.id)}>
                    Retry
                  </button>
                ) : (
                  <span className="mono" style={{ fontSize: 11.5, color: "var(--text-subtle)" }}>
                    {new Date(r.updatedAt).toLocaleTimeString()}
                  </span>
                ),
            },
          ]}
        />
      )}
    </>
  );
}

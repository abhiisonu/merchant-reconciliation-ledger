import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { VirtualTable } from "../components/VirtualTable.js";
import { apiFetch } from "../lib/api.js";

const jobTime = new Intl.DateTimeFormat("en-IN", {
  day: "2-digit", month: "short", year: "numeric",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "Asia/Kolkata",
});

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

function removedDocument(job: JobRow) {
  return job.jobType === "document.ocr" && job.status === "dead_letter" && job.lastError === "Document removed";
}

export default function JobsView({
  onNotify,
  readOnly,
}: {
  onNotify: (msg: string, isError?: boolean) => void;
  readOnly: boolean;
}) {
  const qc = useQueryClient();
  const { data = [], isLoading, isError, refetch } = useQuery({
    queryKey: ["jobs"],
    queryFn: ({ signal }) => apiFetch<JobRow[]>("jobs", { signal }),
    refetchInterval: 5000,
  });

  const retryMut = useMutation({
    mutationFn: (id: string) => apiFetch(`jobs/${id}/retry`, { method: "POST" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["jobs"] });
      onNotify("Job queued for another attempt.");
    },
    onError: (e: Error) => onNotify(e.message, true),
  });

  return (
    <>
      <div className="page-header">
        <div>
          <h2 className="page-title">Background jobs</h2>
          <span className="page-sub">
            Latest 50 jobs, updated every five seconds.
          </span>
        </div>
        <button className="btn" onClick={() => void qc.invalidateQueries({ queryKey: ["jobs"] })}>
          <RefreshCw size={14} /> Refresh
        </button>
      </div>

      <VirtualTable
        ariaLabel="Background jobs"
        data={data}
        loading={isLoading}
        errorMessage={isError ? "Could not load background jobs." : undefined}
        onRetry={() => void refetch()}
        getRowKey={(r) => r.id}
        emptyMessage="No background jobs queued yet."
        columns={[
          {
            key: "type", header: "Job type", width: "155px",
            sortValue: (r) => r.jobType,
            render: (r) => <span title={r.jobType}>{r.jobType === "reconciliation.run" ? "Reconciliation" : r.jobType === "document.ocr" ? "Text extraction" : r.jobType}</span>,
          },
          {
            key: "status",
            header: "Status",
            width: "120px",
            sortValue: (r) => r.status,
            render: (r) => (
              <span
                className={`badge ${
                  removedDocument(r) ? "badge-neutral" : r.status === "completed"
                    ? "badge-success"
                    : r.status === "dead_letter"
                      ? "badge-danger"
                      : "badge-warn"
                }`}
              >
                {removedDocument(r) ? "Removed" : r.status === "dead_letter" ? "Failed" : r.status[0]?.toUpperCase() + r.status.slice(1)}
              </span>
            ),
          },
          { key: "att", header: "Attempts", width: "100px", render: (r) => `${r.attempts}/${r.maxAttempts}` },
          {
            key: "updated", header: "Updated (IST)", width: "190px",
            sortValue: (r) => r.updatedAt,
            render: (r) => <time dateTime={r.updatedAt}>{jobTime.format(new Date(r.updatedAt))}</time>,
          },
          { key: "err", header: "Last error", width: "minmax(180px, 1fr)", render: (r) => r.lastError ?? "—" },
          {
            key: "act",
            header: "Action",
            width: "110px",
            align: "right",
            render: (r) =>
              r.status === "dead_letter" && !removedDocument(r) && !readOnly ? (
                <button className="btn btn-sm" disabled={retryMut.isPending} onClick={() => retryMut.mutate(r.id)}>
                  Retry
                </button>
              ) : "—",
          },
        ]}
      />
    </>
  );
}

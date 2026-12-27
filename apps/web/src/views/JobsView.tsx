import { PageHeader } from "../components/PageHeader.js";
import { useApiQuery } from "../lib/useApiQuery.js";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { VirtualTable } from "../components/VirtualTable.js";
import { apiFetch } from "../lib/api.js";
import { useEffect, useRef } from "react";
import { invalidateKeys, reconciliationKeys } from "../lib/queryKeys.js";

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

export default function JobsView({
  onNotify,
  readOnly,
}: {
  onNotify: (msg: string, isError?: boolean) => void;
  readOnly: boolean;
}) {
  const qc = useQueryClient();
  const query = useApiQuery<JobRow[]>(["jobs"], "jobs", { refetchInterval: 5000 });
  const active = useRef(new Set<string>());
  useEffect(() => {
    if (!query.data) return;
    const pending = query.data.filter(job => job.status === "queued" || job.status === "running");
    const next = new Set(pending.map(job => job.id));
    if ([...active.current].some(id => !next.has(id))) {
      void invalidateKeys(qc, reconciliationKeys);
    }
    active.current = next;
  }, [qc, query.data]);

  const retryMut = useMutation({
    mutationFn: (id: string) => apiFetch(`jobs/${id}/retry`, { method: "POST" }),
    onSuccess: () => {
      void invalidateKeys(qc, ["jobs", "dashboard"]);
      onNotify("Job queued for another attempt.");
    },
    onError: (e: Error) => onNotify(e.message, true),
  });

  return (
    <>
      <PageHeader
        title="Background jobs"
        description="Latest 50 jobs, updated every five seconds."
      >
        <button className="btn" onClick={() => void qc.invalidateQueries({ queryKey: ["jobs"] })}>
          <RefreshCw size={14} /> Refresh
        </button>
      </PageHeader>

      <VirtualTable
        ariaLabel="Background jobs"
        data={query.data ?? []}
        query={query} errorMessage="Could not load background jobs."
        getRowKey={(r) => r.id}
        emptyMessage="No background jobs queued yet."
        columns={[
          {
            key: "type", header: "Job type", width: "155px",
            sortValue: (r) => r.jobType,
            render: (r) => <span title={r.jobType}>{r.jobType === "reconciliation.run" ? "Reconciliation" : r.jobType}</span>,
          },
          {
            key: "status",
            header: "Status",
            width: "120px",
            sortValue: (r) => r.status,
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
                {r.status === "dead_letter" ? "Failed" : r.status[0]?.toUpperCase() + r.status.slice(1)}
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
              r.status === "dead_letter" && !readOnly ? (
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

import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { Modal } from "../../components/Modal.js";
import { apiFetch } from "../../lib/api.js";
import { invalidateKeys } from "../../lib/queryKeys.js";

export interface BatchRow {
  id: string;
  filename: string;
  fileHash: string;
  totalRows: number;
  insertedRows: number;
  duplicateRows: number;
  errorRows: number;
  status: string;
  actor: string;
  createdAt: string;
}

export function ImportBatchHistory({
  batches,
  inspect,
  onInspect,
  readOnly,
  onNotify,
}: {
  batches: UseQueryResult<BatchRow[], Error>;
  inspect: BatchRow | null;
  onInspect: (batch: BatchRow | null) => void;
  readOnly: boolean;
  onNotify: (msg: string, isError?: boolean) => void;
}) {
  const qc = useQueryClient();

  const rollbackBatch = useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ rolledBack: boolean; compensatedCount: number }>(`imports/batches/${id}/rollback`, {
        method: "POST",
      }),
    onSuccess: (res) => {
      onNotify(`Rolled back batch (${res.compensatedCount} unposted record(s) excluded)`);
      onInspect(null);
      void invalidateKeys(qc, ["import-batches", "proposals", "exceptions", "dashboard"]);
    },
    onError: (e: Error) => onNotify(e.message, true),
  });

  const batchErrors = useQuery({
    queryKey: ["batch-errors", inspect?.id],
    enabled: !!inspect?.errorRows,
    queryFn: ({ signal }) =>
      apiFetch<
        {
          id: string;
          rowNumber: number;
          rawRow: string;
          errorMessage: string;
        }[]
      >(`imports/batches/${inspect?.id}/errors`, { signal }),
  });

  return (
    <>
      <section className="card csv-panel">
        <div className="row-between">
          <h3>Import history</h3>
          <button
            className="btn btn-sm"
            disabled={batches.isFetching}
            onClick={() => void batches.refetch()}
          >
            {batches.isFetching ? "Refreshing…" : "Refresh"}
          </button>
        </div>
        {batches.isError && (
          <div role="alert" className="csv-error">
            Could not load batch history. {batches.error.message}
          </div>
        )}
        {batches.isLoading && <div role="status">Loading batches…</div>}
        {batches.data?.length === 0 && <div className="empty-state">No import batches yet.</div>}
        {!!batches.data?.length && (
          <div
            className="csv-scroll"
            role="region"
            aria-label="Latest 50 import batches"
            tabIndex={0}
          >
            <table>
              <thead>
                <tr>
                  <th>File</th>
                  <th>Imported at</th>
                  <th>Actor</th>
                  <th className="num">Rows</th>
                  <th className="num">Inserted</th>
                  <th className="num">Duplicates</th>
                  <th className="num">Quarantined</th>
                  <th>Status</th>
                  <th>SHA-256</th>
                </tr>
              </thead>
              <tbody>
                {batches.data.map((b) => (
                  <tr key={b.id}>
                    <td>
                      <button className="csv-link" onClick={() => onInspect(b)}>
                        {b.filename}
                      </button>
                    </td>
                    <td>{new Date(b.createdAt).toLocaleString()}</td>
                    <td>{b.actor}</td>
                    <td className="num">{b.totalRows}</td>
                    <td className="num">{b.insertedRows}</td>
                    <td className="num">{b.duplicateRows}</td>
                    <td className="num">
                      {b.errorRows ? (
                        <button className="btn btn-sm" onClick={() => onInspect(b)}>
                          {b.errorRows} errors
                        </button>
                      ) : (
                        0
                      )}
                    </td>
                    <td>
                      <span
                        className={`badge ${
                          b.status === "rolled_back"
                            ? "badge-warn"
                            : b.status === "completed"
                              ? "badge-success"
                              : "badge-neutral"
                        }`}
                      >
                        {b.status.replaceAll("_", " ")}
                      </span>
                    </td>
                    <td className="mono" title={b.fileHash}>
                      {b.fileHash.slice(0, 12)}…
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <Modal
        open={!!inspect}
        onClose={() => {
          if (!rollbackBatch.isPending) onInspect(null);
        }}
        label="Import batch details"
        width="min(620px, 94vw)"
      >
        {inspect && (
          <div className="csv-panel">
            <div className="row-between">
              <h3>{inspect.filename}</h3>
              <div className="row-gap">
                {!readOnly &&
                  (inspect.status === "completed" ||
                    inspect.status === "completed_with_errors") && (
                    <button
                      className="btn btn-danger btn-sm"
                      disabled={rollbackBatch.isPending}
                      onClick={() => rollbackBatch.mutate(inspect.id)}
                    >
                      {rollbackBatch.isPending ? "Rolling back…" : "Rollback Unposted Batch"}
                    </button>
                  )}
                <button
                  className="btn btn-sm"
                  disabled={rollbackBatch.isPending}
                  onClick={() => onInspect(null)}
                >
                  Close
                </button>
              </div>
            </div>
            <div>
              {inspect.actor} · {new Date(inspect.createdAt).toLocaleString()} ·{" "}
              {inspect.status.replaceAll("_", " ")}
            </div>
            <div>
              Batch ID <div className="mono">{inspect.id}</div>
            </div>
            <div>
              SHA-256 <div className="mono">{inspect.fileHash}</div>
            </div>
            <strong>
              {inspect.insertedRows} inserted · {inspect.duplicateRows} duplicates ·{" "}
              {inspect.errorRows} quarantined
            </strong>
            {inspect.errorRows > 0 && (
              <>
                {batchErrors.isLoading && <div role="status">Loading quarantined rows…</div>}
                {batchErrors.isError && (
                  <div role="alert">
                    {batchErrors.error.message}{" "}
                    <button className="btn btn-sm" onClick={() => void batchErrors.refetch()}>
                      Retry
                    </button>
                  </div>
                )}
                {batchErrors.data?.map((e) => (
                  <div key={e.id}>
                    <strong>Row {e.rowNumber}</strong> · {e.errorMessage}
                    <div className="mono">{e.rawRow}</div>
                  </div>
                ))}
              </>
            )}
          </div>
        )}
      </Modal>
    </>
  );
}

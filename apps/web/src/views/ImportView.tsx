import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileUp, Sparkles } from "lucide-react";
import { useState } from "react";
import { Modal } from "../components/Modal.js";
import { VirtualTable } from "../components/VirtualTable.js";
import { apiFetch } from "../lib/api.js";

interface BatchRow {
  id: string;
  filename: string;
  fileHash: string;
  totalRows: number;
  errorRows: number;
  status: string;
  actor: string;
  createdAt: string;
}

interface PreviewResult {
  totalRows: number;
  validCount: number;
  errorCount: number;
  errors: { row: number; message: string }[];
}

export default function ImportView({
  onNotify,
  readOnly,
}: {
  onNotify: (msg: string, isError?: boolean) => void;
  readOnly: boolean;
}) {
  const qc = useQueryClient();
  const [csv, setCsv] = useState("");
  const [filename, setFilename] = useState("upload.csv");
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [inspectBatchId, setInspectBatchId] = useState<string | null>(null);

  const batchErrors = useQuery({
    queryKey: ["batch-errors", inspectBatchId],
    enabled: inspectBatchId !== null,
    queryFn: ({ signal }) =>
      apiFetch<{ id: string; rowNumber: number; rawRow: string; errorMessage: string }[]>(
        `imports/batches/${inspectBatchId}/errors`,
        { signal },
      ),
  });

  const batches = useQuery({
    queryKey: ["import-batches"],
    queryFn: ({ signal }) => apiFetch<BatchRow[]>("imports/batches", { signal }),
  });

  const loadExample = useMutation({
    mutationFn: () => apiFetch<{ csv: string }>("example"),
    onSuccess: (r) => {
      setCsv(r.csv);
      setFilename("worked-example.csv");
      setPreview(null);
      onNotify("Synthetic worked example loaded");
    },
    onError: (e: Error) => onNotify(e.message, true),
  });

  const previewMut = useMutation({
    mutationFn: () => apiFetch<PreviewResult>("imports/preview", { body: { csv } }),
    onSuccess: (r) => setPreview(r),
    onError: (e: Error) => onNotify(e.message, true),
  });

  const importMut = useMutation({
    mutationFn: () =>
      apiFetch<{
        batchId: string;
        inserted: number;
        duplicates: number;
        errors: { row: number; message: string }[];
      }>("imports", {
        body: { csv, filename, autoReconcile: true },
        idempotencyKey: `imp-${Date.now()}`,
      }),
    onSuccess: async (r) => {
      await apiFetch("reconciliation/run", { method: "POST" });
      void qc.invalidateQueries();
      setPreview(null);
      onNotify(
        `Imported ${r.inserted} rows (${r.duplicates} duplicates, ${r.errors.length} quarantined)`,
      );
    },
    onError: (e: Error) => onNotify(e.message, true),
  });

  return (
    <>
      <div className="page-header">
        <div>
          <h2 className="page-title">Data Import Wizard</h2>
          <span className="page-sub">
            UTF-8 CSV ingestion with SHA-256 provenance, deduplication &amp; row quarantine
          </span>
        </div>
        {!readOnly && (
          <button
            className="btn"
            disabled={loadExample.isPending}
            onClick={() => loadExample.mutate()}
          >
            <Sparkles size={14} /> Load Worked Example
          </button>
        )}
      </div>

      <div className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div className="row-between">
          <label className="field" style={{ flex: 1, maxWidth: 280 }}>
            Choose CSV file (max 2 MB)
            <input
              type="file"
              accept=".csv"
              disabled={readOnly}
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                if (f.size > 2_000_000) {
                  onNotify("File exceeds 2 MB limit", true);
                  return;
                }
                setFilename(f.name);
                setCsv(await f.text());
                setPreview(null);
              }}
            />
          </label>
          <span className="mono" style={{ fontSize: 12, color: "var(--text-subtle)" }}>
            Header: kind,id,reference,date,amount_paise,fee_paise
          </span>
        </div>

        <textarea
          className="textarea mono"
          rows={9}
          value={csv}
          onChange={(e) => {
            setCsv(e.target.value);
            setPreview(null);
          }}
          placeholder="Paste CSV lines or load the synthetic worked example…"
          aria-label="CSV payload"
        />

        {preview && (
          <div className="toast">
            Preview: {preview.totalRows} total rows · {preview.validCount} valid ·{" "}
            {preview.errorCount} errors
            {preview.errors.slice(0, 3).map((e) => (
              <div key={e.row} style={{ fontSize: 12 }}>
                Row {e.row}: {e.message}
              </div>
            ))}
          </div>
        )}

        {!readOnly && (
          <div className="row-gap">
            <button
              className="btn"
              disabled={!csv || previewMut.isPending}
              onClick={() => previewMut.mutate()}
            >
              Validate Preview
            </button>
            <button
              className="btn btn-primary"
              disabled={!csv || importMut.isPending}
              onClick={() => importMut.mutate()}
            >
              <FileUp size={14} /> Commit Import &amp; Reconcile
            </button>
          </div>
        )}
      </div>

      <div className="card">
        <strong style={{ display: "block", marginBottom: 10, fontSize: 14 }}>
          Import Batch Provenance
        </strong>
        <VirtualTable
          data={batches.data ?? []}
          maxHeight={280}
          emptyMessage="No import batches yet."
          columns={[
            { key: "file", header: "Filename", width: "160px", render: (r) => r.filename },
            { key: "hash", header: "SHA-256", width: "140px", render: (r) => <span className="mono">{r.fileHash.slice(0, 12)}…</span> },
            { key: "rows", header: "Rows", width: "80px", align: "right", render: (r) => r.totalRows },
            {
              key: "errs",
              header: "Quarantined",
              width: "120px",
              align: "right",
              render: (r) =>
                r.errorRows > 0 ? (
                  <button className="btn btn-sm" onClick={() => setInspectBatchId(r.id)}>
                    {r.errorRows} errors
                  </button>
                ) : (
                  "0"
                ),
            },
            { key: "status", header: "Status", width: "150px", render: (r) => <span className="badge badge-neutral">{r.status}</span> },
            { key: "actor", header: "Actor", width: "110px", render: (r) => r.actor },
          ]}
        />
      </div>

      <Modal
        open={inspectBatchId !== null}
        onClose={() => setInspectBatchId(null)}
        label="Quarantined Import Rows"
        width="min(620px, 94vw)"
      >
        <div className="row-between" style={{ marginBottom: 10 }}>
          <h3 style={{ margin: 0 }}>Quarantined Import Rows</h3>
          <button className="btn btn-sm" onClick={() => setInspectBatchId(null)}>Close</button>
        </div>
        {(batchErrors.data ?? []).map((e) => (
          <div key={e.id} style={{ padding: "8px 10px", borderBottom: "1px solid var(--border)", fontSize: 12.5 }}>
            <strong>Row {e.rowNumber}:</strong> {e.errorMessage}
            <div className="mono" style={{ color: "var(--text-subtle)", marginTop: 3 }}>{e.rawRow}</div>
          </div>
        ))}
      </Modal>
    </>
  );
}

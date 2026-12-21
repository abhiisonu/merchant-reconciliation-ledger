import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileUp, Sparkles } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { apiFetch } from "../lib/api.js";
import { invalidateKeys } from "../lib/queryKeys.js";
import {
  canonicalCsv,
  header,
  layout,
  looksLikeJson,
  maxBytes,
  type Mapping,
} from "../lib/importMapping.js";
import { convertIndianExportCsv, convertRazorpayApiExport } from "../lib/indianFormats.js";
import { type ProfileScope } from "../lib/importMappingProfiles.js";
import { decodeTextWithFallback, xlsxToCsv } from "../lib/xlsx.js";
import { ImportBatchHistory, type BatchRow } from "./import/ImportBatchHistory.js";
import {
  ColumnMapping,
  MappingProfiles,
  Preview,
  type PreviewResult,
} from "./import/ImportMappingPanels.js";
import "./ImportView.css";

const empty = { csv: "", filename: "pasted.csv" };

interface ImportResult {
  batchId: string;
  inserted: number;
  duplicates: number;
  errors: { row: number; message: string }[];
  jobId: string | null;
}

interface Job {
  id: string;
  status: "queued" | "running" | "completed" | "dead_letter";
  lastError: string | null;
}

async function digest(bytes: Uint8Array<ArrayBuffer>) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}

function JobStatus({ id }: { id: string }) {
  const qc = useQueryClient();
  const job = useQuery({
    queryKey: ["jobs"],
    queryFn: ({ signal }) => apiFetch<Job[]>("jobs", { signal }),
    select: (jobs) => jobs.find((j) => j.id === id),
    refetchInterval: (query) => {
      const status = query.state.data?.find((j) => j.id === id)?.status;
      return status === "queued" || status === "running" ? 2500 : false;
    },
  });
  const status = job.data?.status;
  useEffect(() => {
    if (status === "completed") {
      void qc.invalidateQueries({
        predicate: (query) => query.queryKey[0] !== "jobs",
      });
    }
  }, [status, qc]);
  return (
    <div>
      Reconciliation{" "}
      <span className="mono" title={id}>
        {id.slice(0, 8)}
      </span>{" "}
      ·{" "}
      {job.isError ? (
        <button className="btn btn-sm" onClick={() => void job.refetch()}>
          Retry status check
        </button>
      ) : job.isFetching && !status ? (
        "Checking status…"
      ) : status === "dead_letter" ? (
        <span className="csv-error">Failed. Retry in Background Jobs. {job.data?.lastError}</span>
      ) : (
        (status ?? "Check Background Jobs for updates.")
      )}
    </div>
  );
}

export default function ImportView({
  onNotify,
  readOnly,
  profileScope,
}: {
  onNotify: (msg: string, isError?: boolean) => void;
  readOnly: boolean;
  profileScope: ProfileScope;
}) {
  const qc = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(empty);
  const [mapping, setMapping] = useState<Mapping>();
  const indianPreset = useMemo(
    () => draft.csv.trim() ? (looksLikeJson(draft.csv) ? convertRazorpayApiExport(draft.csv) : convertIndianExportCsv(draft.csv)) : null,
    [draft.csv],
  );
  const source = useMemo(() => {
    if (!draft.csv.trim() || indianPreset) return null;
    try {
      return layout(draft.csv);
    } catch (error) {
      return error instanceof Error ? error : new Error("Could not read the header.");
    }
  }, [draft.csv, indianPreset]);
  const [dragging, setDragging] = useState(false);
  const [inspect, setInspect] = useState<BatchRow | null>(null);
  const batches = useQuery({
    queryKey: ["import-batches"],
    queryFn: ({ signal }) => apiFetch<BatchRow[]>("imports/batches", { signal }),
  });

  const validation = useMutation({
    mutationFn: async () => {
      const encoder = new TextEncoder();
      const csv = canonicalCsv(draft.csv, mapping);
      const bytes = encoder.encode(csv);
      const result = await apiFetch<PreviewResult>("imports/preview", {
        body: { csv },
      });
      // Retry the same request with the same key, including after a lost response.
      const hash = crypto.subtle ? await digest(bytes) : null;
      const key = hash
        ? await digest(encoder.encode(JSON.stringify([draft.filename, hash])))
        : crypto.getRandomValues(new Uint32Array(4)).join("-");
      return { result, hash, key: "csv-" + key, csv, filename: draft.filename };
    },
  });
  const commit = useMutation({
    mutationFn: ({ csv, filename, key }: { csv: string; filename: string; key: string }) =>
      apiFetch<ImportResult>("imports", {
        body: { csv, filename, autoReconcile: true },
        idempotencyKey: key,
      }),
    onSuccess: (r) => {
      void invalidateKeys(qc, ["import-batches", "proposals", "exceptions", "dashboard", "jobs"]);
      validation.reset();
      setDraft(empty);
      setMapping(undefined);
      onNotify(
        `Imported ${r.inserted} rows · ${r.duplicates} duplicates · ${r.errors.length} quarantined`,
      );
    },
  });

  const load = useMutation({
    mutationFn: async (files: File[] | null) => {
      if (!files) {
        const example = await apiFetch<{ csv: string }>("example");
        return { csv: example.csv, filename: "worked-example.csv" };
      }
      const file = files[0];
      if (files.length !== 1 || !file || !/\.(csv|tsv|json|xlsx)$/i.test(file.name))
        throw new Error("Choose one .csv, .tsv, .json or .xlsx file.");
      if (file.name.length > 120)
        throw new Error("Shorten the filename to 120 characters or fewer.");
      if (file.size > maxBytes) throw new Error("File exceeds the 2 MB limit.");
      const bytes = await file.arrayBuffer();
      const csv = /\.xlsx$/i.test(file.name)
        ? await xlsxToCsv(bytes)
        : decodeTextWithFallback(bytes);
      if (!csv.trim()) throw new Error("Choose a file with at least one data row.");
      return { csv, filename: file.name };
    },
    onMutate: () => {
      validation.reset();
      commit.reset();
    },
    onSuccess: (next) => {
      setMapping(undefined);
      setDraft(next);
    },
  });
  const busy = load.isPending || validation.isPending || commit.isPending;
  const preview = validation.data;
  const duplicate = batches.data?.find((b) => b.fileHash === preview?.hash);
  const result = commit.data;
  const error = load.error ?? validation.error ?? commit.error;
  function edit(next: typeof draft) {
    if (mapping) {
      const previous = source instanceof Error ? undefined : source?.columns;
      try {
        const columns = next.csv.trim() ? layout(next.csv)?.columns : undefined;
        if (JSON.stringify(columns) !== JSON.stringify(previous)) setMapping(undefined);
      } catch {
        setMapping(undefined);
      }
    }
    load.reset();
    validation.reset();
    commit.reset();
    setDraft(next);
  }

  function updateMapping(next: Mapping) {
    load.reset();
    validation.reset();
    commit.reset();
    setMapping(next);
  }

  return (
    <>
      <div className="page-header">
        <div>
          <h2 className="page-title">Import data</h2>
          <span className="page-sub">
            {readOnly
              ? "Review past imports and quarantined rows."
              : "Upload a file or paste records, then validate the mapped evidence."}
          </span>
        </div>
        {!readOnly && (
          <button className="btn" disabled={busy} onClick={() => load.mutate(null)}>
            <Sparkles size={14} /> Load sample data
          </button>
        )}
      </div>

      {!readOnly && (
        <section className="card csv-panel">
          <div className="csv-steps" aria-label="Import workflow progress">
            <div className={`csv-step ${draft.csv.trim() ? "done" : "active"}`}>
              <span className="csv-step-num">1</span>
              <span>Choose source</span>
            </div>
            <div className={`csv-step ${preview ? "done" : draft.csv.trim() ? "active" : ""}`}>
              <span className="csv-step-num">2</span>
              <span>Map and validate</span>
            </div>
            <div className={`csv-step ${result ? "done" : preview?.result.validCount ? "active" : ""}`}>
              <span className="csv-step-num">3</span>
              <span>Import and reconcile</span>
            </div>
          </div>
          <input
            hidden
            ref={fileInput}
            type="file"
            accept=".csv,.tsv,.json,.xlsx,text/csv,text/tab-separated-values,application/json,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            disabled={busy}
            aria-label="Choose CSV, TSV, JSON or XLSX file"
            onChange={(e) => {
              const input = e.currentTarget;
              if (input.files?.length) load.mutate(Array.from(input.files));
            }}
          />
          <button
            className="csv-drop"
            disabled={busy}
            onClick={() => {
              if (!fileInput.current) return;
              fileInput.current.value = "";
              fileInput.current.click();
            }}
            data-dragging={dragging}
            onDragOver={(e) => {
              e.preventDefault();
              if (!busy) setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              if (!busy) load.mutate(Array.from(e.dataTransfer.files));
            }}
          >
            <FileUp size={22} />
            <strong>
              {load.isPending
                ? "Loading data…"
                : dragging
                  ? "Drop file here"
                  : "Choose a file or drop it here"}
            </strong>
            <span className="csv-note">CSV, TSV, JSON or XLSX · Up to 2 MB and 5,000 rows</span>
          </button>
          <div className="row-between" style={{ paddingTop: 2 }}>
            <label htmlFor="csv-input" style={{ fontSize: 13.5 }}>
              <strong>{draft.csv ? `Active Draft · ${draft.filename}` : "Paste CSV, TSV or JSON"}</strong>
            </label>
            <div className="row-gap">

              {draft.csv && (
                <button className="btn btn-sm" disabled={busy} onClick={() => edit(empty)}>
                  Clear Draft
                </button>
              )}
            </div>
          </div>
          <textarea
            id="csv-input"
            className="textarea mono"
            rows={draft.csv ? 5 : 3}
            value={draft.csv}
            disabled={busy}
            spellCheck={false}
            wrap="off"
            aria-label={looksLikeJson(draft.csv) ? "JSON payload" : "CSV payload"}
            onChange={(e) => {
              const csv = e.target.value;
              const filename = draft.filename.startsWith("pasted.")
                ? looksLikeJson(csv)
                  ? "pasted.json"
                  : "pasted.csv"
                : draft.filename;
              edit({ csv, filename });
            }}
            placeholder={header + "\ninvoice,INV-01,ORDER-01,2026-01-01,129900,0"}
          />
          <details className="csv-note">
            <summary>File format and sample header</summary>
            <code>{header}</code>
            <p>
              Text files can use UTF-8, UTF-16 or Windows-1252. Use one record per line for CSV or TSV. For JSON, use an array of flat objects with
              keys for column names. You can map up to 64 columns. Use ISO dates and plain INR or
              integer paise. Only payouts can include a nonzero fee.
            </p>
          </details>
          {indianPreset && (
            <div className="row-between" role="status" style={{ padding: "10px 12px", borderRadius: 6, background: "var(--bg-subtle)", border: "1px solid var(--border)" }}>
              <div style={{ fontSize: 13 }}>
                <strong>Detected {indianPreset.label}</strong> · {indianPreset.convertedRows} row(s) ready
                {indianPreset.notes.length > 0 && (
                  <div style={{ color: "var(--text-muted)", marginTop: 2 }}>
                    {indianPreset.notes.join(" ")}
                  </div>
                )}
              </div>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy || indianPreset.convertedRows === 0}
                onClick={() => {
                  setMapping(undefined);
                  edit({ csv: indianPreset.csv, filename: draft.filename });
                }}
              >
                Convert to canonical CSV
              </button>
            </div>
          )}
          {source instanceof Error ? (
            <div className="csv-error" role="alert">
              {source.message}
            </div>
          ) : (
            source && (
              <ColumnMapping
                columns={source.columns}
                map={mapping ?? source.mapping}
                disabled={busy}
                onChange={updateMapping}
              />
            )
          )}
          {source && !(source instanceof Error) && <MappingProfiles
            key={JSON.stringify([profileScope.tenant, profileScope.login])}
            scope={profileScope}
            columns={source && !(source instanceof Error) ? source.columns : []}
            validatedMapping={
              preview?.result.validCount && source && !(source instanceof Error)
                ? (mapping ?? source.mapping)
                : undefined
            }
            disabled={busy}
            onApply={updateMapping}
          />}
          {error && (
            <div role="alert" className="csv-error">
              {error.message}
            </div>
          )}
          {preview && <Preview result={preview.result} />}
          {duplicate && (
            <div role="status">
              This CSV already appears in batch history.{" "}
              <button className="btn btn-sm" onClick={() => setInspect(duplicate)}>
                View batch
              </button>
            </div>
          )}
          <div className="row-gap">
            <button
              className={preview ? "btn" : "btn btn-primary"}
              disabled={busy || !draft.csv.trim() || source instanceof Error || !!indianPreset}
              onClick={() => {
                load.reset();
                commit.reset();
                validation.mutate();
              }}
            >
              {validation.isPending ? "Validating…" : "Validate Preview"}
            </button>
            <button
              className="btn btn-accent"
              disabled={busy || !preview?.result.validCount || !!duplicate || batches.isLoading}
              onClick={() => {
                if (preview) commit.mutate(preview);
              }}
            >
              <FileUp size={14} /> {commit.isPending ? "Importing…" : "Commit Import & Reconcile"}
            </button>
          </div>
          {result && (
            <div className="csv-result" role="status">
              <strong>Batch {result.batchId.slice(0, 8)} saved</strong> · {result.inserted} imported
              · {result.duplicates} duplicates · {result.errors.length} quarantined
              {result.jobId ? (
                <JobStatus id={result.jobId} />
              ) : (
                <div>No new rows to reconcile.</div>
              )}
            </div>
          )}
        </section>
      )}

      <ImportBatchHistory
        batches={batches}
        inspect={inspect}
        onInspect={setInspect}
        readOnly={readOnly}
        onNotify={onNotify}
      />
    </>
  );
}

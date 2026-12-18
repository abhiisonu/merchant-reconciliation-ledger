import { DocumentReviewButton } from "../components/DocumentReview.js";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileUp, Sparkles } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Modal } from "../components/Modal.js";
import { apiFetch, formatInr } from "../lib/api.js";
import {
  canonicalCsv,
  fields,
  header,
  layout,
  looksLikeJson,
  maxBytes,
  unitFor,
  type Mapping,
} from "../lib/importMapping.js";
import {
  applyMappingProfile,
  createMappingProfile,
  readMappingProfiles,
  writeMappingProfiles,
  type MappingProfile,
  type ProfileScope,
} from "../lib/importMappingProfiles.js";
import { decodeTextWithFallback, xlsxToCsv } from "../lib/xlsx.js";
import "./ImportView.css";

const empty = { csv: "", filename: "pasted.csv" };

function ColumnMapping({
  columns,
  map,
  onChange,
  disabled,
}: {
  columns: string[];
  map: Mapping;
  onChange: (next: Mapping) => void;
  disabled: boolean;
}) {
  return (
    <fieldset className="csv-columns" disabled={disabled}>
      <legend>Map columns</legend>
      <p className="csv-note">
        Review the suggested columns. Unselected columns are omitted. Batch history records the
        SHA-256 of the mapped CSV.
      </p>
      {fields.map((field) => (
        <label className="field" key={field}>
          {
            {
              kind: "Evidence kind",
              id: "External ID",
              reference: "Reference",
              date: "Date (YYYY-MM-DD)",
              amount: "Amount",
              fee: "Fee",
            }[field]
          }
          <select
            className="select"
            value={map[field]}
            onChange={(event) => {
              const key = event.target.value;
              const next = { ...map, [field]: key };
              if (field === "amount" || field === "fee")
                next[`${field}Unit`] = unitFor(key ? (columns[Number(key)] ?? "") : "");
              onChange(next);
            }}
          >
            <option value="">Select column</option>
            {field === "kind" &&
              ["invoice", "payment", "payout", "bank"].map((k) => (
                <option key={k} value={"=" + k}>
                  All rows · {k}
                </option>
              ))}
            {field === "fee" && <option value="=0">No fees · 0</option>}
            {columns.map((label, i) => (
              <option key={i} value={i}>
                {label}
              </option>
            ))}
          </select>
        </label>
      ))}
      {(["amount", "fee"] as const).map((field) =>
        map[field] === "=0" ? null : (
          <label className="field" key={field}>
            {field === "amount" ? "Amount unit" : "Fee unit"}
            <select
              className="select"
              value={map[`${field}Unit`]}
              disabled={!map[field] || !!unitFor(columns[Number(map[field])] ?? "")}
              onChange={(event) => onChange({ ...map, [`${field}Unit`]: event.target.value })}
            >
              <option value="">Choose unit</option>
              <option value="paise">Integer paise</option>
              <option value="inr">Rupees (INR)</option>
            </select>
          </label>
        ),
      )}
    </fieldset>
  );
}

function MappingProfiles({
  scope,
  columns,
  validatedMapping,
  disabled,
  onApply,
}: {
  scope: ProfileScope;
  columns: string[];
  validatedMapping: Mapping | undefined;
  disabled: boolean;
  onApply: (mapping: Mapping) => void;
}) {
  const [saved, setSaved] = useState(() => {
    try {
      return {
        profiles: readMappingProfiles(localStorage, scope),
        readError: false,
      };
    } catch {
      return { profiles: [], readError: true };
    }
  });
  const [name, setName] = useState("");
  const [selected, setSelected] = useState("");
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>();
  const profile = saved.profiles.find((entry) => entry.name === selected);
  const applicable = profile ? applyMappingProfile(profile, columns) : null;

  function persist(update: (profiles: MappingProfile[]) => MappingProfile[], success: string) {
    try {
      const profiles = update(readMappingProfiles(localStorage, scope));
      writeMappingProfiles(localStorage, scope, profiles);
      setSaved({ profiles, readError: false });
      setFeedback({ text: success });
    } catch (error) {
      setFeedback({
        text: error instanceof Error ? error.message : "Browser storage is unavailable.",
        error: true,
      });
    }
  }

  return (
    <fieldset className="csv-columns" disabled={disabled}>
      <legend>Mapping profiles</legend>
      <p className="csv-note">
        Profiles save column assignments and units for this login and workspace in this browser.
      </p>
      {!!saved.profiles.length && (
        <>
          <label className="field">
            Saved profile
            <select
              className="select"
              value={selected}
              onChange={(event) => {
                setSelected(event.target.value);
                setFeedback(undefined);
              }}
            >
              <option value="">Select profile</option>
              {saved.profiles.map((entry) => (
                <option key={entry.name}>{entry.name}</option>
              ))}
            </select>
          </label>
          <div className="csv-profile-actions row-gap">
            <button
              type="button"
              className="btn btn-sm"
              disabled={!applicable}
              onClick={() => {
                if (applicable) {
                  onApply(applicable);
                  setFeedback({
                    text: "Profile applied. Validate the updated mapping.",
                  });
                }
              }}
            >
              Apply profile
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={!profile}
              onClick={() => {
                persist(
                  (profiles) => profiles.filter((entry) => entry.name !== selected),
                  "Profile removed.",
                );
                setSelected("");
              }}
            >
              Remove profile
            </button>
          </div>
          {profile && !applicable && (
            <p className="csv-note">Load data with the source column names used by this profile.</p>
          )}
        </>
      )}
      {validatedMapping ? (
        <>
          <label className="field">
            New profile name
            <input
              className="input"
              maxLength={60}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <div className="csv-profile-actions row-gap">
            <button
              type="button"
              className="btn btn-sm"
              disabled={!name.trim()}
              onClick={() => {
                persist((profiles) => {
                  const next = createMappingProfile(name, validatedMapping, columns);
                  if (
                    profiles.some((entry) => entry.name.toLowerCase() === next.name.toLowerCase())
                  )
                    throw new Error("A profile with that name already exists.");
                  return [...profiles, next];
                }, "Profile saved.");
              }}
            >
              Save profile
            </button>
          </div>
        </>
      ) : (
        <p className="csv-note">
          Validate a mapped file with at least one valid row to save its mapping.
        </p>
      )}
      {saved.readError && (
        <p className="csv-error" role="alert">
          Saved mapping profiles could not be read.
        </p>
      )}
      {feedback && (
        <p
          className={feedback.error ? "csv-error" : "csv-note"}
          role={feedback.error ? "alert" : "status"}
        >
          {feedback.text}
        </p>
      )}
    </fieldset>
  );
}

interface BatchRow {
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

interface PreviewResult {
  totalRows: number;
  validCount: number;
  errorCount: number;
  preview: {
    rowNumber: number;
    kind: string;
    externalId: string;
    reference: string;
    businessDate: string;
    amountPaise: string;
    feePaise: string;
  }[];
  errors: { row: number; message: string; rawRow: string }[];
}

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

function Preview({ result }: { result: PreviewResult }) {
  return (
    <>
      <div className="row-gap" role="status">
        <strong>{result.totalRows} data rows</strong>
        <span className="badge badge-success">{result.validCount} valid</span>
        <span className={result.errorCount ? "badge badge-warn" : "badge"}>
          {result.errorCount} invalid
        </span>
      </div>
      {result.errors.length > 0 && (
        <div className="csv-issues" tabIndex={0} role="region" aria-label="Validation errors">
          <strong>
            Showing {result.errors.length} of {result.errorCount} invalid rows
          </strong>
          {result.errors.map((e) => (
            <div key={e.row}>
              <strong>Row {e.row}</strong> · {e.message}
              <div className="mono">{e.rawRow}</div>
            </div>
          ))}
        </div>
      )}
      {result.validCount > 0 ? (
        <>
          <div className="csv-scroll" role="region" tabIndex={0} aria-label="Preview rows">
            <table>
              <caption>
                Showing {result.preview.length} of {result.validCount} valid rows
              </caption>
              <thead>
                <tr>
                  <th>Row</th>
                  <th>Kind</th>
                  <th>ID</th>
                  <th>Reference</th>
                  <th>Date</th>
                  <th className="num">Amount</th>
                  <th className="num">Fee</th>
                </tr>
              </thead>
              <tbody>
                {result.preview.map((r) => (
                  <tr key={r.rowNumber}>
                    <td>{r.rowNumber}</td>
                    <td>{r.kind}</td>
                    <td>{r.externalId}</td>
                    <td>{r.reference}</td>
                    <td>{r.businessDate}</td>
                    <td className="num">{formatInr(r.amountPaise)}</td>
                    <td className="num">{formatInr(r.feePaise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="csv-note">
            Import skips exact duplicates and quarantines invalid rows and conflicting IDs.
          </p>
        </>
      ) : (
        <p className="csv-error">Fix at least one row before importing.</p>
      )}
    </>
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
  const source = useMemo(() => {
    if (!draft.csv.trim()) return null;
    try {
      return layout(draft.csv);
    } catch (error) {
      return error instanceof Error ? error : new Error("Could not read the header.");
    }
  }, [draft.csv]);
  const [dragging, setDragging] = useState(false);
  const [inspect, setInspect] = useState<BatchRow | null>(null);

  const rollbackBatch = useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ rolledBack: boolean; compensatedCount: number }>(`imports/batches/${id}/rollback`, {
        method: "POST",
      }),
    onSuccess: (res) => {
      onNotify(`Rolled back batch (${res.compensatedCount} unposted record(s) excluded)`);
      setInspect(null);
      void qc.invalidateQueries();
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
      void qc.invalidateQueries();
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
              : "Upload a file, paste records or review an invoice before importing."}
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
              <fieldset disabled={busy} style={{ border: "none", padding: 0, margin: 0, display: "inline-flex", minWidth: 0, flexWrap: "wrap", gap: 6 }}>
                <DocumentReviewButton
                  onDraft={(csv) => edit({ csv, filename: "reviewed-invoice.csv" })}
                />
              </fieldset>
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
              disabled={busy || !draft.csv.trim() || source instanceof Error}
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
                      <button className="csv-link" onClick={() => setInspect(b)}>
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
                        <button className="btn btn-sm" onClick={() => setInspect(b)}>
                          {b.errorRows} errors
                        </button>
                      ) : (
                        0
                      )}
                    </td>
                    <td>
                      <span className={`badge ${b.status === "rolled_back" ? "badge-warn" : b.status === "completed" ? "badge-success" : "badge-neutral"}`}>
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
        onClose={() => setInspect(null)}
        label="Import batch details"
        width="min(620px, 94vw)"
      >
        {inspect && (
          <div className="csv-panel">
            <div className="row-between">
              <h3>{inspect.filename}</h3>
              <div className="row-gap">
                {!readOnly &&
                  (inspect.status === "completed" || inspect.status === "completed_with_errors") && (
                    <button
                      className="btn btn-danger btn-sm"
                      disabled={rollbackBatch.isPending}
                      onClick={() => rollbackBatch.mutate(inspect.id)}
                    >
                      {rollbackBatch.isPending ? "Rolling back…" : "Rollback Unposted Batch"}
                    </button>
                  )}
                <button className="btn btn-sm" onClick={() => setInspect(null)}>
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

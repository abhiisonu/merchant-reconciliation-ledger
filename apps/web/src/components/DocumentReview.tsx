import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { RotateCw, ScanLine, ZoomIn, ZoomOut } from "lucide-react";
import { apiFetch } from "../lib/api.js";
import { Modal } from "./Modal.js";
import "./documents.css";

interface Page {
  page: number;
  preview?: string;
  warning?: string;
  dimensions: [number, number];
  words: {
    text: string;
    line: string;
    box: [number, number, number, number];
    confidence: number;
  }[];
}
interface DocumentResult {
  digest: string;
  pages: Page[];
}
interface Upload {
  name: string;
  result?: DocumentResult;
  source?: File;
  error?: string;
  retryFile?: File;
}
class RetryableRecognitionError extends Error {}

const blank = { id: "", reference: "", date: "", amount: "" };
const maxFiles = 8;
const types = ["image/png", "image/jpeg", "application/pdf"];

function validInvoice(form: typeof blank) {
  return (
    /^[\w-]{1,64}$/.test(form.id) &&
    /^[\w-]{1,64}$/.test(form.reference) &&
    /^\d{4}-\d{2}-\d{2}$/.test(form.date) &&
    /[1-9]/.test(form.amount) &&
    /^(?:[1-9]\d{0,11}|0)(?:\.\d{1,2})?$/.test(form.amount)
  );
}

function imageUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Could not read this image."));
    reader.readAsDataURL(file);
  });
}

async function recognize(
  file: File,
  signal: AbortSignal,
): Promise<DocumentResult> {
  if (!types.includes(file.type) || file.size > 5_000_000 || !file.size)
    throw Error("Choose a PNG, JPEG, or PDF up to 5 MB.");
  const response = await fetch("/api/v1/documents/recognize", {
    method: "POST",
    headers: {
      "Content-Type": file.type,
      "X-ReconcileX-Client": "local",
    },
    body: file,
    signal,
  }).catch(() => {
    throw new RetryableRecognitionError(
      "Could not reach document review. Please retry.",
    );
  });
  const result = await response.json().catch(() => null);
  if (response.status === 429 || response.status >= 500)
    throw new RetryableRecognitionError(
      result?.message ??
        "Document review is temporarily unavailable. Please retry.",
    );
  if (!response.ok || !result)
    throw Error(
      result?.message ?? "Could not process this document. Please retry.",
    );
  if (file.type === "application/pdf") {
    return {
      digest: result.digest,
      pages: result.pages.map((page: Page) => ({
        ...page,
        preview: `data:image/jpeg;base64,${page.preview}`,
      })),
    };
  }
  return {
    digest: result.digest,
    pages: [
      {
        page: 1,
        dimensions: result.dimensions,
        words: result.words,
        preview: await imageUrl(file),
      },
    ],
  };
}

export function DocumentReviewButton({
  onDraft,
}: {
  onDraft?: (csv: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const availability = useQuery({
    queryKey: ["document-capabilities"],
    queryFn: () => apiFetch<{ imageReview: boolean; pdfReview?: boolean }>("documents/capabilities"),
  });

  return (
    <>
      {availability.data?.imageReview && (
        <button className="btn" onClick={() => setOpen(true)}>
          <ScanLine size={16} /> Review invoice documents
        </button>
      )}
      {__WORKSPACE_MODULES__.archive && <button className="btn" onClick={() => setArchiveOpen(true)}>
        Document archive
      </button>}
      {archiveOpen && <DocumentArchive close={() => setArchiveOpen(false)} />}
      {open && (
        <DocumentReview pdfEnabled={availability.data?.pdfReview === true} close={() => setOpen(false)} onDraft={onDraft} />
      )}
    </>
  );
}

function DocumentReview({
  pdfEnabled,
  close,
  onDraft,
}: {
  pdfEnabled: boolean;
  close: () => void;
  onDraft?: ((csv: string) => void) | undefined;
}) {
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [active, setActive] = useState(0);
  const [activePage, setActivePage] = useState(0);
  const [selection, setSelection] = useState<number | null>(null);
  const [zoomPct, setZoomPct] = useState(100);
  const [rotDeg, setRotDeg] = useState(0);
  const [forms, fill] = useState<Record<number, typeof blank>>({});
  const [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const completed = uploads.filter(
    (upload) => upload.result || upload.error,
  ).length;
  const failed = uploads.filter((upload) => upload.error).length;
  const busy = completed < uploads.length;
  const failedUpload = uploads[active];
  const doc = uploads[active]?.result;
  const page = doc?.pages[activePage];
  const word = selection === null ? null : page?.words[selection];
  const form = forms[active] ?? blank;
  const invoices = Object.values(forms).filter(validInvoice);

  const suggestFields = () => {
    if (!page?.words.length) return;
    const tokens = page.words.map((w) => w.text.trim());
    const joined = tokens.join(" ");
    const foundId =
      tokens.find((t) => /^(?:INV|NS|CD|RV|BILL)[-_A-Z0-9]{2,}$/i.test(t)) ?? form.id;
    const foundRef =
      tokens.find((t) => /^(?:ORD|OR|REF|SET)[-_A-Z0-9]{2,}$/i.test(t)) ?? form.reference;
    const foundDate = tokens.find((t) => /^\d{4}-\d{2}-\d{2}$/.test(t)) ?? form.date;
    const amtMatch = /(?:INR|Total|Rs\.?)\s*([1-9]\d*(?:\.\d{1,2})?)/i.exec(joined);
    const foundAmt = amtMatch?.[1] ?? form.amount;
    fill((current) => ({
      ...current,
      [active]: {
        id: foundId,
        reference: foundRef,
        date: foundDate,
        amount: foundAmt,
      },
    }));
  };

  async function processFile(file: File, index: number, signal: AbortSignal) {
    let upload: Upload;
    try {
      if (!pdfEnabled && file.type === "application/pdf") {
        throw Error("This workspace accepts PNG or JPEG images only.");
      }
      upload = {
        name: file.name,
        source: file,
        result: await recognize(file, signal),
      };
    } catch (err) {
      upload = {
        name: file.name,
        error:
          err instanceof Error
            ? err.message
            : "Could not process this document.",
        ...(err instanceof RetryableRecognitionError && { retryFile: file }),
      };
    }
    if (signal.aborted) return;
    setUploads((current) =>
      current.map((entry, i) => (i === index ? upload : entry)),
    );
  }

  async function uploadBatch(files: File[]) {
    if (!files.length) return;
    if (files.length > maxFiles) {
      setError(`Choose up to ${maxFiles} documents at a time.`);
      return;
    }
    controller.current?.abort();
    const batch = new AbortController();
    controller.current = batch;
    setError("");
    setActive(0);
    setActivePage(0);
    setSelection(null);
    fill({});
    setUploads(files.map((file) => ({ name: file.name })));
    for (const [index, file] of files.entries()) {
      await processFile(file, index, batch.signal);
      if (batch.signal.aborted) return;
    }
  }

  return (
    <Modal
      label="Invoice document review"
      width="min(1000px,94vw)"
      open
      onClose={close}
    >
      <div className="document-review">
        <h3>Invoice document review</h3>
        <p>
          {pdfEnabled
            ? "Choose up to eight PNG, JPEG or PDF files, each up to 5 MB. PDFs can have up to four pages."
            : "Choose up to eight PNG or JPEG images, each up to 5 MB."} Select recognized words to locate them on the
          page, then enter one invoice per document.
        </p>
        <label className="field">
          Invoice documents
          <input
            type="file"
            accept={pdfEnabled ? types.join(",") : "image/png,image/jpeg"}
            multiple
            disabled={busy}
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = "";
              void uploadBatch(files);
            }}
          />
        </label>
        <p role="status">
          {uploads.length > 0 &&
            `${completed} of ${uploads.length} documents processed · ${failed} failed`}
        </p>
        {error && <p role="alert">{error}</p>}
        {uploads.length > 0 && (
          <label className="field">
            Document
            <select
              className="input"
              value={active}
              onChange={(e) => {
                setActive(Number(e.target.value));
                setActivePage(0);
                setSelection(null);
                setZoomPct(100);
                setRotDeg(0);
              }}
            >
              {uploads.map((upload, index) => (
                <option key={index} value={index}>
                  {upload.name} ·{" "}
                  {upload.error
                    ? "Failed"
                    : upload.result
                      ? "Ready for review"
                      : "Processing"}
                </option>
              ))}
            </select>
          </label>
        )}
        {failedUpload?.error && <p role="alert">{failedUpload.error}</p>}
        {failedUpload?.retryFile && (
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => {
              const file = failedUpload.retryFile;
              if (!file || !controller.current) return;
              setUploads((current) =>
                current.map((entry, i) =>
                  i === active ? { name: file.name } : entry,
                ),
              );
              void processFile(file, active, controller.current.signal);
            }}
          >
            Retry this document
          </button>
        )}
        {doc && doc.pages.length > 1 && (
          <label className="field">
            Page
            <select
              className="input"
              value={activePage}
              onChange={(e) => {
                setActivePage(Number(e.target.value));
                setSelection(null);
                setZoomPct(100);
                setRotDeg(0);
              }}
            >
              {doc.pages.map((current, index) => (
                <option key={current.page} value={index}>
                  Page {current.page} of {doc.pages.length}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="document-grid">
          {page?.preview && (
            <div className="document-preview-pane">
              <div className="document-toolbar">
                <div className="row-gap" style={{ gap: 4 }}>
                  <button
                    type="button"
                    className="btn btn-sm btn-icon"
                    aria-label="Zoom out document"
                    disabled={zoomPct <= 75}
                    onClick={() => setZoomPct((z) => Math.max(75, z - 25))}
                  >
                    <ZoomOut size={13} />
                  </button>
                  <span className="mono" style={{ minWidth: 40, textAlign: "center" }}>{zoomPct}%</span>
                  <button
                    type="button"
                    className="btn btn-sm btn-icon"
                    aria-label="Zoom in document"
                    disabled={zoomPct >= 200}
                    onClick={() => setZoomPct((z) => Math.min(200, z + 25))}
                  >
                    <ZoomIn size={13} />
                  </button>
                </div>
                <div className="row-gap" style={{ gap: 4 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setRotDeg((r) => (r + 90) % 360)}
                  >
                    <RotateCw size={12} /> Rotate
                  </button>
                  {(zoomPct !== 100 || rotDeg !== 0) && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        setZoomPct(100);
                        setRotDeg(0);
                      }}
                    >
                      Fit
                    </button>
                  )}
                </div>
              </div>
              <div className="document-viewport">
                <div
                  className="document-source"
                  style={{
                    width: `${zoomPct}%`,
                    transform: rotDeg ? `rotate(${rotDeg}deg)` : undefined,
                  }}
                >
                  <img
                    src={page.preview}
                    alt={`Invoice preview, page ${page.page}`}
                  />
                  {word && (
                    <span
                      aria-hidden="true"
                      style={{
                        left: (100 * word.box[0]) / page.dimensions[0] + "%",
                        top: (100 * word.box[1]) / page.dimensions[1] + "%",
                        width: (100 * word.box[2]) / page.dimensions[0] + "%",
                        height: (100 * word.box[3]) / page.dimensions[1] + "%",
                      }}
                    />
                  )}
                </div>
              </div>
            </div>
          )}
          {doc && page && (
            <div>
              <div className="row-between" style={{ marginBottom: 4 }}>
                <h4 style={{ margin: 0 }}>Recognized text</h4>
                {page.words.length > 0 && (
                  <button type="button" className="btn btn-sm" onClick={suggestFields}>
                    Suggest fields
                  </button>
                )}
              </div>
              {page.words.length > 0 && (
                <p style={{ margin: "2px 0 6px" }}>
                  {page.words.filter((w) => w.confidence >= 70).length} high-confidence ·{" "}
                  {page.words.filter((w) => w.confidence < 70).length} flagged (&lt;70%)
                </p>
              )}
              {page.warning && <p>{page.warning}</p>}
              {page.words.length > 0 && (
                <div
                  className="document-words"
                  aria-label="Recognized words"
                  onKeyDown={(e) => {
                    if (!page.words.length) return;
                    if (e.key === "ArrowRight") {
                      e.preventDefault();
                      setSelection((cur) => (cur === null ? 0 : (cur + 1) % page.words.length));
                    } else if (e.key === "ArrowLeft") {
                      e.preventDefault();
                      setSelection((cur) =>
                        cur === null ? 0 : (cur - 1 + page.words.length) % page.words.length,
                      );
                    }
                  }}
                >
                  {page.words.map((w, i) => (
                    <button
                      type="button"
                      aria-pressed={selection === i}
                      key={i}
                      title={Math.round(w.confidence) + "% engine confidence"}
                      className={w.confidence < 70 ? "low" : ""}
                      onClick={() => setSelection(i)}
                    >
                      {w.text}
                    </button>
                  ))}
                </div>
              )}
              {word && (
                <>
                  <p>
                    Selected <b>{word.text}</b> · {Math.round(word.confidence)}%
                    engine confidence {word.confidence < 70 ? "(Low — verify)" : ""}
                  </p>
                  <div className="document-quickfill">
                    <span style={{ fontSize: 12, color: "var(--text-subtle)" }}>Assign to:</span>
                    {(
                      [
                        ["id", "Invoice ID"],
                        ["reference", "Order Ref"],
                        ["date", "Date"],
                        ["amount", "Amount"],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          const cleaned =
                            key === "amount" ? word.text.replace(/[^\d.]/g, "") : word.text.trim();
                          fill((current) => ({
                            ...current,
                            [active]: { ...form, [key]: cleaned },
                          }));
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </>
              )}
              <div className="document-fields">
                {(["id", "reference", "date", "amount"] as const).map(
                  (field, i) => (
                    <label className="field" key={field}>
                      {
                        [
                          "Invoice ID",
                          "Order reference",
                          "Invoice date",
                          "Total in INR",
                        ][i]
                      }
                      <input
                        className="input"
                        maxLength={64}
                        type={field === "date" ? "date" : "text"}
                        inputMode={field === "amount" ? "decimal" : undefined}
                        value={form[field]}
                        onChange={(e) => {
                          const value = e.target.value;
                          fill((current) => ({
                            ...current,
                            [active]: { ...form, [field]: value },
                          }));
                        }}
                      />
                    </label>
                  ),
                )}
              </div>
              <details>
                <summary>Source fingerprint</summary>
                <code>{doc.digest}</code>
              </details>
              {__WORKSPACE_MODULES__.archive && uploads[active]?.source && (
                <PreserveDocument
                  key={doc.digest}
                  file={uploads[active].source}
                  digest={doc.digest}
                />
              )}
            </div>
          )}
        </div>
        {completed > failed && (
          <div className="document-actions">
            <p>
              {invoices.length} of {completed - failed} ready to export
            </p>
            <button
              className="btn btn-primary"
              disabled={busy || !invoices.length}
              onClick={() => {
                const rows = invoices.map((invoice) => {
                  const [rupees = "", fraction = ""] =
                    invoice.amount.split(".");
                  const paise =
                    BigInt(rupees) * 100n + BigInt(fraction.padEnd(2, "0"));
                  return `invoice,${invoice.id},${invoice.reference},${invoice.date},${paise},0`;
                });
                const csv = [
                  "kind,id,reference,date,amount_paise,fee_paise",
                  ...rows,
                ].join("\n");
                if (onDraft) onDraft(csv);
                else {
                  const a = document.createElement("a");
                  a.href =
                    "data:text/csv;charset=utf-8," + encodeURIComponent(csv);
                  a.download = "reviewed-invoices.csv";
                  a.click();
                }
                close();
              }}
            >
              {onDraft ? "Use values in import draft" : "Download reviewed CSV"}
            </button>
          </div>
        )}
        <button className="btn" onClick={close}>
          Close
        </button>
      </div>
    </Modal>
  );
}

function PreserveDocument({ file, digest }: { file: File; digest: string }) {
  const qc = useQueryClient();
  const preserve = useMutation({
    mutationFn: async () => {
      const response = await fetch(
        "/api/v1/documents/archive/" +
          digest +
          "?" +
          new URLSearchParams({ filename: file.name.slice(0, 160) }),
        {
          method: "POST",
          headers: {
            "Content-Type": file.type,
            "X-ReconcileX-Client": "local",
          },
          body: file,
        },
      );
      const result = await response.json();
      if (!response.ok)
        throw Error(result.message ?? "Could not preserve document.");
      return result as { outcome: string };
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["document-archive"] }),
  });
  return (
    <div>
      <button
        className="btn"
        disabled={preserve.isPending || preserve.isSuccess}
        onClick={() => preserve.mutate()}
      >
        Preserve original in workspace
      </button>
      {preserve.isSuccess && (
        <p role="status">
          {preserve.data.outcome === "duplicate"
            ? "Original already preserved."
            : "Original preserved."}
        </p>
      )}
      {preserve.isError && <p role="alert">{preserve.error.message}</p>}
    </div>
  );
}

interface ArchiveEntry {
  digest: string;
  filename: string;
  bytes: number;
  storedAt: string;
  actor: string;
}
export function DocumentArchive({ close }: { close: () => void }) {
  const qc = useQueryClient();
  const { data, isError, isPending, refetch } = useQuery({
    queryKey: ["document-archive"],
    queryFn: () => apiFetch<ArchiveEntry[]>("documents/archive"),
  });
  const session = useQuery({
    queryKey: ["document-archive-member"],
    queryFn: () => apiFetch<{ role: string }>("me"),
  });
  const [selected, select] = useState("");
  const [query, setQuery] = useState("");
  const matches = data?.filter(file =>
    [file.filename, file.digest, file.actor].some(value => value.toLowerCase().includes(query.trim().toLowerCase()))
  );
  const remove = useMutation({
    mutationFn: (digest: string) =>
      apiFetch("documents/archive/" + digest + "/remove", { method: "POST" }),
    onSuccess: () => {
      select("");
      void qc.invalidateQueries({ queryKey: ["document-archive"] });
    },
  });
  return (
    <Modal
      open
      label="Document archive"
      onClose={close}
      width="min(740px,94vw)"
    >
      <div className="document-review">
        <h3>Document archive</h3>
        <p>
          Only originals explicitly preserved during review appear here. The
          workspace can hold up to 100 files and 100 MB.
        </p>
        {!!data?.length && (
          <label className="field">Find a document
            <input className="input" type="search" placeholder="Filename, fingerprint or uploader" value={query}
              onChange={e => { setQuery(e.target.value); select(""); }} />
          </label>
        )}
        {isPending ? (
          <p>Loading documents…</p>
        ) : isError ? (
          <button className="btn" onClick={() => void refetch()}>
            Could not load documents. Retry
          </button>
        ) : !data.length ? (
          <p>No preserved documents.</p>
        ) : (
          !matches?.length ? <p role="status">No matching documents.</p> :
          matches.map((item) => (
            <div
              key={item.digest}
              className="hairline-row"
              style={{ flexWrap: "wrap", overflowWrap: "anywhere" }}
            >
              <div>
                <b>{item.filename}</b>
                <p>
                  {Math.ceil(item.bytes / 1024)} KB ·{" "}
                  {new Date(item.storedAt).toLocaleString()} · {item.actor}
                </p>
                <p className="mono" title={item.digest}>
                  SHA-256 · {item.digest.slice(0,16)}…
                </p>
              </div>
              <div className="row-gap">
                <a
                  className="btn btn-sm"
                  href={"/api/v1/documents/archive/" + item.digest}
                >
                  Download
                </a>
                {session.data?.role === "admin" &&
                  (selected === item.digest ? (
                    <>
                      <button className="btn btn-sm" onClick={() => select("")}>
                        Cancel
                      </button>
                      <button
                        className="btn btn-sm"
                        disabled={remove.isPending}
                        onClick={() => remove.mutate(item.digest)}
                      >
                        Confirm removal
                      </button>
                    </>
                  ) : (
                    <button
                      className="btn btn-sm"
                      onClick={() => {
                        remove.reset();
                        select(item.digest);
                      }}
                    >
                      Remove
                    </button>
                  ))}
              </div>
            </div>
          ))
        )}
        {remove.isError && <p role="alert">{remove.error.message}</p>}
        <button className="btn" onClick={close}>
          Close
        </button>
      </div>
    </Modal>
  );
}

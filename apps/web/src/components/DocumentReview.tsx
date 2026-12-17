import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ScanLine } from "lucide-react";
import { apiFetch } from "../lib/api.js";
import { Modal } from "./Modal.js";
import "./documents.css";

interface Result {
  digest: string;
  dimensions: [number, number];
  words: {
    text: string;
    line: string;
    box: [number, number, number, number];
    confidence: number;
  }[];
}
const blank = { id: "", reference: "", date: "", amount: "" };
function imageUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Could not read this image."));
    reader.readAsDataURL(file);
  });
}

export function DocumentReviewButton({
  onDraft,
}: {
  onDraft?: (csv: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const availability = useQuery({
    queryKey: ["document-capabilities"],
    queryFn: () => apiFetch<{ imageReview: boolean }>("documents/capabilities"),
  });
  if (!availability.data?.imageReview) return null;
  return (
    <>
      <button className="btn" onClick={() => setOpen(true)}>
        <ScanLine size={16} /> Review invoice image
      </button>
      {open && (
        <DocumentReview close={() => setOpen(false)} onDraft={onDraft} />
      )}
    </>
  );
}

function DocumentReview({
  close,
  onDraft,
}: {
  close: () => void;
  onDraft?: ((csv: string) => void) | undefined;
}) {
  const [image, setImage] = useState("");
  const [selection, setSelection] = useState<number | null>(null);
  const [form, fill] = useState(blank);
  const recognize = useMutation({
    mutationFn: async (file: File) => {
      if (
        !["image/png", "image/jpeg"].includes(file.type) ||
        file.size > 5_000_000 ||
        !file.size
      )
        throw Error("Choose a PNG or JPEG under 5 MB.");
      setImage(await imageUrl(file));
      const r = await fetch("/api/v1/documents/recognize", {
        method: "POST",
        headers: {
          "Content-Type": file.type,
          "X-ReconcileX-Client": "local",
        },
        body: file,
      });
      const result = await r.json();
      if (!r.ok) throw Error(result.message ?? "Could not process image.");
      return result as Result;
    },
  });
  const doc = recognize.data;
  const word = selection === null ? null : doc?.words[selection];
  const valid =
    /[1-9]/.test(form.amount) &&
    /^[\w-]{1,64}$/.test(form.id) &&
    /^[\w-]{1,64}$/.test(form.reference) &&
    /^\d{4}-\d{2}-\d{2}$/.test(form.date) &&
    /[1-9]/.test(form.amount) &&
    /^(?:[1-9]\d{0,11}|0)(?:\.\d{1,2})?$/.test(form.amount);
  return (
    <Modal
      label="Invoice image review"
      width="min(1000px,94vw)"
      open
      onClose={close}
    >
      <div className="document-review">
        <h3>Invoice image review</h3>
        <p>
          Select a PNG or JPEG. Click recognized words to locate them on the
          source image, then enter the verified invoice values.
        </p>
        <label className="field">
          Invoice image
          <input
            type="file"
            accept="image/png,image/jpeg"
            disabled={recognize.isPending}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              fill(blank);
              setSelection(null);
              setImage("");
              recognize.mutate(file);
            }}
          />
        </label>
        <p role="status">
          {recognize.isPending
            ? "Reading image…"
            : doc
              ? `${doc.words.length} words detected`
              : ""}
        </p>
        {recognize.error && <p role="alert">{recognize.error.message}</p>}
        <div className="document-grid">
          {image && (
            <div className="document-source">
              <img src={image} alt="Selected invoice" />
              {word && doc && (
                <span
                  aria-hidden="true"
                  style={{
                    left: (100 * word.box[0]) / doc.dimensions[0] + "%",
                    top: (100 * word.box[1]) / doc.dimensions[1] + "%",
                    width: (100 * word.box[2]) / doc.dimensions[0] + "%",
                    height: (100 * word.box[3]) / doc.dimensions[1] + "%",
                  }}
                />
              )}
            </div>
          )}
          {doc && (
            <div>
              <h4>Recognized text</h4>
              <div className="document-words" aria-label="Recognized words">
                {doc.words.map((w, i) => (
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
              {word && (
                <p>
                  Selected <b>{word.text}</b> · {Math.round(word.confidence)}%
                  engine confidence
                </p>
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
                        onChange={(e) =>
                          fill({ ...form, [field]: e.target.value })
                        }
                      />
                    </label>
                  ),
                )}
              </div>
              <button
                className="btn btn-primary"
                disabled={!valid}
                onClick={() => {
                  const [rupees = "", fraction = ""] = form.amount.split(".");
                  const paise =
                    BigInt(rupees) * 100n + BigInt(fraction.padEnd(2, "0"));
                  const csv = `kind,id,reference,date,amount_paise,fee_paise\ninvoice,${form.id},${form.reference},${form.date},${paise},0`;
                  if (onDraft) onDraft(csv);
                  else {
                    const a = document.createElement("a");
                    a.href =
                      "data:text/csv;charset=utf-8," + encodeURIComponent(csv);
                    a.download = "reviewed-invoice.csv";
                    a.click();
                  }
                  close();
                }}
              >
                {onDraft
                  ? "Use values in import draft"
                  : "Download reviewed CSV"}
              </button>
              <details>
                <summary>Source fingerprint</summary>
                <code>{doc.digest}</code>
              </details>
            </div>
          )}
        </div>
        <button className="btn" onClick={close}>
          Close
        </button>
      </div>
    </Modal>
  );
}

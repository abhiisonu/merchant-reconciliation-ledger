import { parseDelimitedRow } from "./importMapping.js";

/**
 * Client-side preset converters for common Indian payment-gateway settlement
 * reports (Razorpay-style) and bank statements (HDFC/ICICI/SBI-style).
 * Converts recognized layouts to RupeeTrace's canonical 6-column CSV:
 *   kind,id,reference,date,amount_paise,fee_paise
 *
 * These presets reflect documented public export schemas and require human
 * review in the import preview before committing.
 */

export type IndianFormatId = "razorpay-settlement" | "indian-bank-statement";

export interface IndianConversionResult {
  format: IndianFormatId;
  label: string;
  csv: string;
  convertedRows: number;
  skippedRows: number;
  notes: string[];
}

const CANONICAL_HEADER = "kind,id,reference,date,amount_paise,fee_paise";

const MONTHS: Record<string, string> = {
  jan: "01",
  feb: "02",
  mar: "03",
  apr: "04",
  may: "05",
  jun: "06",
  jul: "07",
  aug: "08",
  sep: "09",
  oct: "10",
  nov: "11",
  dec: "12",
};

function normHeader(raw: string): string {
  return raw
    .replace(/^\uFEFF/, "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function splitCsvLine(line: string): string[] {
  try { return parseDelimitedRow(line, ",", 1); }
  catch { return []; }
}

function safeId(raw: string, fallback: string): string {
  const cleaned = raw.trim().replace(/[^A-Za-z0-9_-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  return (cleaned || fallback).slice(0, 64);
}

/**
 * Exact decimal INR string -> integer paise (BigInt, no floating point).
 * Accepts optional ₹/Rs. prefix and Indian/international comma separators.
 */
export function parseInrToPaise(raw: string): bigint | null {
  const formatted = raw.trim().replace(/^(?:₹|rs\.?|inr)\s*/i, "");
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3})(?:\.\d{1,2})?$/.test(formatted)) return null;
  const cleaned = formatted.replace(/,/g, "");
  if (!cleaned || cleaned.length > 21) return null;
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!m) return null;
  const rupees = BigInt(m[1]!);
  const paise = BigInt((m[2] ?? "").padEnd(2, "0"));
  const amount = rupees * 100n + paise;
  return amount <= 9223372036854775807n ? amount : null;
}

/**
 * Normalizes common Indian date formats to YYYY-MM-DD:
 *   YYYY-MM-DD, ISO timestamps, DD/MM/YYYY, DD-MM-YYYY, DD/MM/YY, DD-MMM-YYYY, DD MMM YY
 */
function validDate(value: string): string | null {
  const date = new Date(value + "T00:00:00Z");
  return !value.startsWith("0000") && Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === value ? value : null;
}

export function normalizeIndianDate(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/.exec(s);
  if (iso) return validDate(`${iso[1]}-${iso[2]}-${iso[3]}`);

  const dmy = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2}|\d{4})(?:\s.*)?$/.exec(s);
  if (dmy) {
    const day = Number(dmy[1]);
    const month = Number(dmy[2]);
    const year = dmy[3]!.length === 2 ? 2000 + Number(dmy[3]) : Number(dmy[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return validDate(`${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`);
    }
  }

  const dMonY = /^(\d{1,2})[\s/-]+([A-Za-z]{3,9})[\s/-]+(\d{2}|\d{4})$/.exec(s);
  if (dMonY) {
    const month = MONTHS[dMonY[2]!.slice(0, 3).toLowerCase()];
    const day = Number(dMonY[1]);
    const year = dMonY[3]!.length === 2 ? 2000 + Number(dMonY[3]) : Number(dMonY[3]);
    if (month && day >= 1 && day <= 31) {
      return validDate(`${year}-${month}-${String(day).padStart(2, "0")}`);
    }
  }
  return null;
}

/**
 * Extracts a NEFT/RTGS/IMPS/UPI/Razorpay settlement reference or UTR from
 * an Indian bank statement narration line.
 */
export function extractUtrFromNarration(narration: string, fallbackRef = ""): string {
  const text = narration.trim();
  const patterns: [RegExp, boolean][] = [
    [/\b(set_[A-Za-z0-9]{8,20})\b/, false],
    [/\b(HDFCN\d{10,16}|ICICR\d{10,16}|SBIN\d{10,16}|UTIB\d{10,16}|AXIS[A-Z0-9]{10,16})\b/i, true],
    [/\b(?:UTR|RRN)[\s:/-]*([A-Z0-9]{10,22})/i, true],
    [/\bIMPS[/:\s-]+(\d{10,16})/i, true],
    [/\bUPI[/:\s-]+(\d{12})/i, true],
    [/\b(?:NEFT|RTGS)\s*(?:CR|DR)?[\s:/-]*([A-Z0-9]{10,22})/i, true],
  ];
  for (const [re, upper] of patterns) {
    const match = re.exec(text);
    if (match?.[1]) return safeId(upper ? match[1].toUpperCase() : match[1], "BANK-REF");
  }
  return /^[A-Za-z0-9_-]{1,64}$/.test(fallbackRef.trim()) ? fallbackRef.trim() : "";
}

function findCol(headers: string[], candidates: string[]): number {
  for (const cand of candidates) {
    const idx = headers.indexOf(cand);
    if (idx >= 0) return idx;
  }
  return -1;
}

function findReportHeader(lines: string[]): { format: IndianFormatId; index: number; headers: string[] } | null {
  for (let i = 0; i < Math.min(lines.length, 15); i++) {
    const line = lines[i]?.trim() ?? "";
    if (!line || !line.includes(",")) continue;
    const headers = splitCsvLine(line).map(normHeader);
    if (new Set(headers).size !== headers.length) continue;
    const hasRzpId = findCol(headers, ["entity_id", "payment_id", "transaction_id"]) >= 0;
    const hasRzpSettle = findCol(headers, ["settlement_id", "settlement_utr", "utr"]) >= 0;
    const hasRzpAmt = findCol(headers, ["amount", "gross_amount"]) >= 0;
    if (hasRzpId && hasRzpSettle && hasRzpAmt) return {format:"razorpay-settlement",index:i,headers};

    const hasDate = findCol(headers, ["date", "txn_date", "transaction_date", "value_date", "value_dt"]) >= 0;
    const hasNarration = findCol(headers, ["narration", "description", "particulars", "transaction_remarks", "remarks"]) >= 0;
    const hasCredit = findCol(headers, ["deposit_amt", "deposit", "credit", "credit_amount", "cr_amt"]) >= 0;
    if (hasDate && hasNarration && hasCredit) return {format:"indian-bank-statement",index:i,headers};
  }
  return null;
}

export function detectIndianFormat(csv: string): IndianFormatId | null {
  return findReportHeader(csv.replace(/^\uFEFF/, "").split(/\r?\n/))?.format ?? null;
}

function convertRazorpay(lines: string[], headerIdx: number, headers: string[]): IndianConversionResult {
  const idIdx = findCol(headers, ["entity_id", "payment_id", "transaction_id"]);
  const typeIdx = findCol(headers, ["type", "transaction_type"]);
  const amountIdx = findCol(headers, ["amount", "gross_amount"]);
  const feeIdx = findCol(headers, ["fee", "gateway_fee"]);
  const taxIdx = findCol(headers, ["tax", "gst", "fee_tax"]);
  const orderIdx = findCol(headers, ["order_id", "reference", "receipt"]);
  const settleIdx = findCol(headers, ["settlement_id", "payout_id"]);
  const utrIdx = findCol(headers, ["settlement_utr", "utr"]);
  const dateIdx = findCol(headers, ["created_at", "date"]);
  const settlementDateIdx = findCol(headers, ["settled_at", "settlement_date"]);
  const currencyIdx = findCol(headers, ["currency"]);
  const creditIdx = findCol(headers, ["credit", "net_amount"]);
  const debitIdx = findCol(headers, ["debit"]);
  const settledIdx = findCol(headers, ["settled"]);
  const holdIdx = findCol(headers, ["on_hold"]);

  const out = [CANONICAL_HEADER];
  let convertedRows = 0;
  let skippedRows = 0;
  const notes: string[] = [];
  let gstFoldedCount = 0;
  const blocked = new Set<string>();
  const converted: { groups: string[]; lines: string[] }[] = [];

  for (let i = headerIdx + 1; i < lines.length; i++) {
    const raw = lines[i]?.trim() ?? "";
    if (!raw) continue;
    const cols = splitCsvLine(raw);
    if (!cols.length || cols.length !== headers.length) return { format: "razorpay-settlement", label: "Razorpay settlement report", csv: CANONICAL_HEADER, convertedRows: 0, skippedRows: lines.length - headerIdx - 1, notes: ["Malformed CSV row. Correct the source before converting."] };
    const groups = [cols[utrIdx], cols[settleIdx]].filter(Boolean).map(value => value!.trim().toUpperCase());
    const skip = () => { skippedRows++; for (const group of groups.length ? groups : [""]) blocked.add(group); };
    if ((currencyIdx >= 0 && cols[currencyIdx]?.toUpperCase() !== "INR") ||
        (settledIdx >= 0 && cols[settledIdx]?.toLowerCase() !== "true") ||
        (holdIdx >= 0 && cols[holdIdx]?.toLowerCase() !== "false")) { skip(); continue; }
    const type = (typeIdx >= 0 ? cols[typeIdx] : "payment")?.toLowerCase() ?? "payment";
    if (type !== "payment" && type !== "capture") {
      skip();
      continue;
    }
    const entityId = (cols[idIdx] ?? "").trim();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(entityId)) { skip(); continue; }
    const date = normalizeIndianDate(cols[dateIdx] ?? "");
    const gross = parseInrToPaise(cols[amountIdx] ?? "");
    const settlementDate = settlementDateIdx >= 0 ? normalizeIndianDate(cols[settlementDateIdx] ?? "") : date;
    if (!date || !settlementDate || settlementDate < date || gross === null || gross <= 0n) {
      skip();
      continue;
    }
    const fee = feeIdx >= 0 ? parseInrToPaise(cols[feeIdx] ?? "") : 0n;
    const tax = taxIdx >= 0 ? parseInrToPaise(cols[taxIdx] ?? "") : 0n;
    if (fee === null || tax === null) { skip(); continue; }
    if (tax > 0n) gstFoldedCount++;
    const reportedCredit = creditIdx >= 0 ? parseInrToPaise(cols[creditIdx] ?? "") : null;
    const debit = debitIdx >= 0 ? parseInrToPaise(cols[debitIdx] || "0") : 0n;
    const totalFee = creditIdx >= 0 && reportedCredit !== null ? gross - reportedCredit : fee + tax;
    if (debit !== 0n || (creditIdx >= 0 && (reportedCredit === null || totalFee < 0n ||
        (totalFee !== fee && totalFee !== fee + tax)))) { skip(); continue; }
    if (totalFee >= gross) {
      skip();
      continue;
    }
    const ref = (cols[orderIdx] || entityId).trim();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(ref)) { skip(); continue; }
    const utr = (utrIdx >= 0 ? cols[utrIdx] ?? "" : "").trim().toUpperCase();
    const settlement = (settleIdx >= 0 ? cols[settleIdx] ?? "" : "").trim();
    if (utr && !/^[A-Z0-9]{6,24}$/.test(utr)) { skip(); continue; }
    // A reserved prefix preserves independent transfer identity across payout portions.
    const payoutId = /^[A-Z0-9]{6,24}$/.test(utr) ? `UTR_${utr}--${entityId}`
      : /^[A-Za-z0-9_-]+$/.test(settlement) ? `${settlement}-${entityId}` : "";
    if (!payoutId || payoutId.length > 64) { skip(); continue; }
    converted.push({ groups, lines: [`payment,${entityId},${ref},${date},${gross},0`,
      `payout,${payoutId},${entityId},${settlementDate},${gross},${totalFee}`] });
  }

  for (const row of converted) {
    if (blocked.has("") || row.groups.some(group => blocked.has(group))) { skippedRows++; continue; }
    out.push(...row.lines);
    convertedRows += row.lines.length;
  }
  if (blocked.size) notes.push("Held transfer groups with unsupported or invalid members. Review their source records separately.");
  if (gstFoldedCount > 0) {
    notes.push(`Checked gateway fee and tax (GST) for ${gstFoldedCount} row(s).`);
  }
  if (skippedRows > 0) {
    notes.push(`Skipped ${skippedRows} non-payment or invalid row(s) (e.g. refunds/adjustments — record those via Payment Returns).`);
  }
  return {
    format: "razorpay-settlement",
    label: "Razorpay settlement report",
    csv: out.join("\n"),
    convertedRows,
    skippedRows,
    notes,
  };
}

function convertIndianBank(lines: string[], headerIdx: number, headers: string[]): IndianConversionResult {
  const dateIdx = findCol(headers, ["date", "txn_date", "transaction_date", "value_date", "value_dt"]);
  const narrIdx = findCol(headers, ["narration", "description", "particulars", "transaction_remarks", "remarks"]);
  const refIdx = findCol(headers, ["chq_ref_no", "chq_no", "ref_no", "reference", "reference_no"]);
  const creditIdx = findCol(headers, ["deposit_amt", "deposit", "credit", "credit_amount", "cr_amt"]);
  const debitIdx = findCol(headers, ["withdrawal_amt", "withdrawal", "debit", "debit_amount", "dr_amt"]);
  const currencyIdx = findCol(headers, ["currency"]);

  const out = [CANONICAL_HEADER];
  let convertedRows = 0;
  let skippedRows = 0;
  let extractedUtrCount = 0;

  for (let i = headerIdx + 1; i < lines.length; i++) {
    const raw = lines[i]?.trim() ?? "";
    if (!raw) continue;
    const cols = splitCsvLine(raw);
    const credit = parseInrToPaise(cols[creditIdx] ?? "");
    const date = normalizeIndianDate(cols[dateIdx] ?? "");
    if (cols.length !== headers.length || !date || credit === null || credit <= 0n ||
        (debitIdx >= 0 && parseInrToPaise(cols[debitIdx] || "0") !== 0n) ||
        (currencyIdx >= 0 && cols[currencyIdx]?.toUpperCase() !== "INR")) {
      skippedRows++;
      continue;
    }
    const narration = cols[narrIdx] ?? "";
    const chqRef = refIdx >= 0 ? cols[refIdx] ?? "" : "";
    const utr = extractUtrFromNarration(narration, chqRef);
    if (utr !== safeId(chqRef, "UNKNOWN-REF") && utr !== "UNKNOWN-REF") extractedUtrCount++;
    const rowId = (chqRef || utr).trim();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(rowId) || !utr) { skippedRows++; continue; }
    out.push(`bank,${rowId},${utr},${date},${credit},0`);
    convertedRows++;
  }

  const notes: string[] = [];
  if (extractedUtrCount > 0) {
    notes.push(`Extracted UTR/reference from narration for ${extractedUtrCount} credit row(s).`);
  }
  if (skippedRows > 0) {
    notes.push(`Skipped ${skippedRows} debit, zero, or summary row(s).`);
  }
  return {
    format: "indian-bank-statement",
    label: "Indian bank statement",
    csv: out.join("\n"),
    convertedRows,
    skippedRows,
    notes,
  };
}

export function convertIndianExportCsv(csv: string): IndianConversionResult | null {
  if (csv.length > 2_000_000) return null;
  const lines = csv.replace(/^\uFEFF/, "").split(/\r?\n/);
  const report = findReportHeader(lines);
  if (!report) return null;
  return report.format === "razorpay-settlement"
    ? convertRazorpay(lines,report.index,report.headers)
    : convertIndianBank(lines,report.index,report.headers);
}

/** Accept an offline export of the documented settlement reconciliation API envelope. */
export function convertRazorpayApiExport(source: string): IndianConversionResult | null {
  if (!source.trimStart().startsWith("{") || source.length > 2_000_000) return null;
  let envelope: unknown;
  try { envelope = JSON.parse(source); } catch { return null; }
  if (!envelope || typeof envelope !== "object" || !("items" in envelope) ||
      !Array.isArray(envelope.items) || !("entity" in envelope) || envelope.entity !== "collection") return null;
  const items: unknown[] = envelope.items;
  if (items.length > 2500 || !items.length) return null;
  const fields = ["entity_id","type","order_id","settlement_id","settlement_utr","created_at","settled_at",
    "amount","fee","tax","credit","debit","currency","settled","on_hold"];
  const money = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? (BigInt(value) / 100n).toString() + "." + (BigInt(value) % 100n).toString().padStart(2,"0") : "";
  const date = (value: unknown) => {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > 253402214399) return "";
    const result = new Date((value + 19800) * 1000);
    return Number.isFinite(result.getTime()) ? result.toISOString().slice(0,10) : "";
  };
  const quote = (value: unknown) => '"' + String(value ?? "").replaceAll('"','""') + '"';
  const rows = items.map(item => {
    const record = item && typeof item === "object" ? item as Record<string,unknown> : {};
    return fields.map(field => {
      const value = record[field];
      if (["amount","fee","tax","credit","debit"].includes(field)) return quote(money(value));
      if (field === "created_at" || field === "settled_at") return quote(date(value));
      if (typeof value === "string" || typeof value === "boolean") return quote(value);
      return '""';
    }).join(",");
  });
  const result = convertIndianExportCsv([fields.join(","), ...rows].join("\n"));
  return result && {...result, label:"Razorpay settlement API export",
    notes:["Amounts interpreted as integer paise. Timestamps converted to Asia/Kolkata dates.", ...result.notes]};
}

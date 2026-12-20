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
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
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
  const cleaned = raw
    .trim()
    .replace(/^(?:₹|rs\.?|inr)\s*/i, "")
    .replace(/,/g, "");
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
  return safeId(fallbackRef || text.slice(0, 24), "UNKNOWN-REF");
}

function findCol(headers: string[], candidates: string[]): number {
  for (const cand of candidates) {
    const idx = headers.indexOf(cand);
    if (idx >= 0) return idx;
  }
  return -1;
}

export function detectIndianFormat(csv: string): IndianFormatId | null {
  const lines = csv.replace(/^\uFEFF/, "").split(/\r?\n/);
  for (let i = 0; i < Math.min(lines.length, 15); i++) {
    const line = lines[i]?.trim() ?? "";
    if (!line || !line.includes(",")) continue;
    const headers = splitCsvLine(line).map(normHeader);
    const hasRzpId = findCol(headers, ["entity_id", "payment_id", "transaction_id"]) >= 0;
    const hasRzpSettle = findCol(headers, ["settlement_id", "settlement_utr", "utr"]) >= 0;
    const hasRzpAmt = findCol(headers, ["amount", "gross_amount"]) >= 0;
    if (hasRzpId && hasRzpSettle && hasRzpAmt) return "razorpay-settlement";

    const hasDate = findCol(headers, ["date", "txn_date", "transaction_date", "value_date", "value_dt"]) >= 0;
    const hasNarration = findCol(headers, ["narration", "description", "particulars", "transaction_remarks", "remarks"]) >= 0;
    const hasCredit = findCol(headers, ["deposit_amt", "deposit", "credit", "credit_amount", "cr_amt"]) >= 0;
    if (hasDate && hasNarration && hasCredit) return "indian-bank-statement";
  }
  return null;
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
  const dateIdx = findCol(headers, ["created_at", "settled_at", "date", "settlement_date"]);

  const out = [CANONICAL_HEADER];
  let convertedRows = 0;
  let skippedRows = 0;
  const notes: string[] = [];
  let gstFoldedCount = 0;

  for (let i = headerIdx + 1; i < lines.length; i++) {
    const raw = lines[i]?.trim() ?? "";
    if (!raw) continue;
    const cols = splitCsvLine(raw);
    const type = (typeIdx >= 0 ? cols[typeIdx] : "payment")?.toLowerCase() ?? "payment";
    if (type !== "payment" && type !== "capture") {
      skippedRows++;
      continue;
    }
    const entityId = (cols[idIdx] ?? "").trim();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(entityId)) { skippedRows++; continue; }
    const date = normalizeIndianDate(cols[dateIdx] ?? "");
    const gross = parseInrToPaise(cols[amountIdx] ?? "");
    if (!date || gross === null || gross <= 0n) {
      skippedRows++;
      continue;
    }
    const fee = feeIdx >= 0 ? parseInrToPaise(cols[feeIdx] ?? "") : 0n;
    const tax = taxIdx >= 0 ? parseInrToPaise(cols[taxIdx] ?? "") : 0n;
    if (fee === null || tax === null) { skippedRows++; continue; }
    if (tax > 0n) gstFoldedCount++;
    const totalFee = fee + tax;
    if (totalFee >= gross) {
      skippedRows++;
      continue;
    }
    const ref = safeId((orderIdx >= 0 ? cols[orderIdx] : "") || entityId, entityId);
    const utr = (utrIdx >= 0 ? cols[utrIdx] ?? "" : "").trim().toUpperCase();
    const settlement = (settleIdx >= 0 ? cols[settleIdx] ?? "" : "").trim();
    // A reserved prefix preserves independent transfer identity across payout portions.
    const payoutId = /^[A-Z0-9]{6,24}$/.test(utr) ? `UTR_${utr}--${entityId}`
      : /^[A-Za-z0-9_-]+$/.test(settlement) ? `${settlement}-${entityId}` : "";
    if (!payoutId || payoutId.length > 64) { skippedRows++; continue; }
    out.push(`payment,${entityId},${ref},${date},${gross},0`);
    out.push(`payout,${payoutId},${entityId},${date},${gross},${totalFee}`);
    convertedRows += 2;
  }

  if (gstFoldedCount > 0) {
    notes.push(`Combined gateway fee + tax (GST) into fee_paise for ${gstFoldedCount} row(s).`);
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
    if (!date || credit === null || credit <= 0n) {
      skippedRows++;
      continue;
    }
    const narration = cols[narrIdx] ?? "";
    const chqRef = refIdx >= 0 ? cols[refIdx] ?? "" : "";
    const utr = extractUtrFromNarration(narration, chqRef);
    if (utr !== safeId(chqRef, "UNKNOWN-REF") && utr !== "UNKNOWN-REF") extractedUtrCount++;
    const rowId = safeId(chqRef || utr, `BNK-${i}`);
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
  const lines = csv.replace(/^\uFEFF/, "").split(/\r?\n/);
  for (let i = 0; i < Math.min(lines.length, 15); i++) {
    const line = lines[i]?.trim() ?? "";
    if (!line || !line.includes(",")) continue;
    const headers = splitCsvLine(line).map(normHeader);
    const hasRzpId = findCol(headers, ["entity_id", "payment_id", "transaction_id"]) >= 0;
    const hasRzpSettle = findCol(headers, ["settlement_id", "settlement_utr", "utr"]) >= 0;
    const hasRzpAmt = findCol(headers, ["amount", "gross_amount"]) >= 0;
    if (hasRzpId && hasRzpSettle && hasRzpAmt) {
      return convertRazorpay(lines, i, headers);
    }

    const hasDate = findCol(headers, ["date", "txn_date", "transaction_date", "value_date", "value_dt"]) >= 0;
    const hasNarration = findCol(headers, ["narration", "description", "particulars", "transaction_remarks", "remarks"]) >= 0;
    const hasCredit = findCol(headers, ["deposit_amt", "deposit", "credit", "credit_amount", "cr_amt"]) >= 0;
    if (hasDate && hasNarration && hasCredit) {
      return convertIndianBank(lines, i, headers);
    }
  }
  return null;
}

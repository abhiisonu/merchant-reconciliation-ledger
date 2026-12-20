import { MAX_PAISE } from "./index.js";

export type CsvEvidenceKind = "invoice" | "payment" | "payout" | "bank";

export interface ParsedCsvRow {
  rowNumber: number;
  kind: CsvEvidenceKind;
  externalId: string;
  reference: string;
  businessDate: string;
  amountPaise: string;
  feePaise: string;
  rawRow: string;
}

export interface CsvRowError {
  row: number;
  rawRow: string;
  message: string;
}

export interface CsvParseResult {
  totalRows: number;
  validRows: ParsedCsvRow[];
  errors: CsvRowError[];
}

export const CSV_HEADER = "kind,id,reference,date,amount_paise,fee_paise";
const VALID_KINDS = new Set<string>(["invoice", "payment", "payout", "bank"]);

export function isValidIsoDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith("0000")) return false;
  const parsed = new Date(`${date}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

export function parseCsvLine(raw: string, rowNumber: number): ParsedCsvRow {
  const cols = raw.split(",").map((c) => c.trim());
  if (cols.length !== 6) {
    throw new Error("Expected exactly 6 comma-separated columns");
  }
  const [kind, id, ref, date, amount, fee] = cols;
  if (!kind || !VALID_KINDS.has(kind)) {
    throw new Error("Invalid source kind (expected invoice, payment, payout, or bank)");
  }
  if (!id || !/^[\w-]{1,64}$/.test(id)) {
    throw new Error("Invalid external id (1-64 alphanumeric, _ or - characters)");
  }
  if (!ref || !/^[\w-]{1,64}$/.test(ref)) {
    throw new Error("Invalid reference (1-64 alphanumeric, _ or - characters)");
  }
  if (!date || !isValidIsoDate(date)) {
    throw new Error("Invalid business date (expected YYYY-MM-DD)");
  }
  if (
    !amount ||
    !fee ||
    !/^(0|[1-9]\d{0,18})$/.test(amount) ||
    !/^(0|[1-9]\d{0,18})$/.test(fee)
  ) {
    throw new Error("Invalid paise integer string");
  }
  const amountBig = BigInt(amount);
  const feeBig = BigInt(fee);
  if (amountBig <= 0n || amountBig > MAX_PAISE || feeBig > MAX_PAISE) {
    throw new Error("Paise amount out of bounds");
  }
  if (feeBig >= amountBig) {
    throw new Error("Fee cannot equal or exceed gross amount");
  }
  if (kind !== "payout" && feeBig !== 0n) {
    throw new Error("Only payout records may specify a nonzero fee");
  }

  return {
    rowNumber,
    kind: kind as CsvEvidenceKind,
    externalId: id,
    // Order references are case-insensitive. Settlement links point to exact source IDs.
    reference: kind === "invoice" || kind === "payment" ? ref.toUpperCase() : ref,
    businessDate: date,
    amountPaise: amount,
    feePaise: fee,
    rawRow: raw,
  };
}

export function parseCsvDocument(csv: string, maxRows = 5000): CsvParseResult {
  const cleaned = csv.replace(/^\uFEFF/, "").trimEnd();
  if (!cleaned) {
    throw new Error("CSV payload is empty");
  }
  const lines = cleaned.split(/\r?\n/);
  const header = lines.shift()?.trim();
  if (header !== CSV_HEADER) {
    throw new Error(`Invalid CSV header; expected "${CSV_HEADER}"`);
  }
  if (lines.length === 0 || lines.length > maxRows) {
    throw new Error(`CSV must contain between 1 and ${maxRows} data rows`);
  }

  const validRows: ParsedCsvRow[] = [];
  const errors: CsvRowError[] = [];

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const rowNumber = i + 2;
    if (raw.trim().length === 0) {
      errors.push({ row: rowNumber, rawRow: raw, message: "Blank row" });
      continue;
    }
    try {
      validRows.push(parseCsvLine(raw, rowNumber));
    } catch (err) {
      errors.push({
        row: rowNumber,
        rawRow: raw,
        message: err instanceof Error ? err.message : "Invalid row",
      });
    }
  }

  // Preview and import must reject the same conflicting identities in either order.
  const payloads = new Map<string, string>();
  const conflicts = new Set<string>();
  const identity = (row: ParsedCsvRow) => `${row.kind}\0${row.externalId}`;
  const canonicalPayload = (row: ParsedCsvRow) =>
    `${row.reference}\0${row.businessDate}\0${row.amountPaise}\0${row.feePaise}`;
  for (const row of validRows) {
    const key = identity(row);
    const sig = canonicalPayload(row);
    if (payloads.has(key) && payloads.get(key) !== sig) conflicts.add(key);
    payloads.set(key, sig);
  }
  const accepted = validRows.filter(row => {
    if (!conflicts.has(identity(row))) return true;
    errors.push({
      row: row.rowNumber, rawRow: row.rawRow,
      message: "Duplicate identifier within same file has conflicting payload",
    });
    return false;
  });
  return {
    totalRows: lines.length,
    validRows: accepted,
    errors: errors.sort((a, b) => a.row - b.row),
  };
}

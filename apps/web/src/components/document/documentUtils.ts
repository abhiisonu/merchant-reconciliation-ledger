export interface Page {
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

export interface DocumentResult {
  digest: string;
  pages: Page[];
}

export interface Upload {
  name: string;
  result?: DocumentResult;
  source?: File;
  error?: string;
  retryFile?: File;
}

export class RetryableRecognitionError extends Error {}

export const blank = { id: "", reference: "", date: "", amount: "" };
export const maxFiles = 8;
export const types = ["image/png", "image/jpeg", "application/pdf"];

export function invoiceDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return false;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

// Accept complete positive INR tokens only. Stripping arbitrary characters can
// turn a negative or misread amount into a plausible but unrelated invoice.
export function invoiceAmount(value: string) {
  const raw = value.trim().replace(/^(?:₹|INR|Rs\.?)\s*/i, "");
  if (raw.length > 20 || !/^(?:0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+|[1-9]\d?(?:,\d{2})+,\d{3})(?:\.\d{1,2})?$/.test(raw))
    return "";
  const amount = raw.replaceAll(",", "");
  return /[1-9]/.test(amount) && /^\d{1,12}(?:\.\d{1,2})?$/.test(amount) ? amount : "";
}

export function validInvoice(form: typeof blank) {
  return (
    /^[\w-]{1,64}$/.test(form.id) &&
    /^[\w-]{1,64}$/.test(form.reference) &&
    invoiceDate(form.date) &&
    !!form.amount && invoiceAmount(form.amount) === form.amount
  );
}

export function extractFieldsFromWords(
  words: Page["words"],
  fallback: typeof blank,
): typeof blank {
  const tokens = words.map((w) => w.text.trim());
  const lines = new Map<string, string[]>();
  for (const word of words) {
    const line = lines.get(word.line) ?? [];
    line.push(word.text.trim());
    lines.set(word.line, line);
  }
  const totals: string[] = [];
  for (const line of lines.values()) {
    const match = /^(?:grand\s+)?total\b\s*:?\s*(.+)$/i.exec(line.join(" "));
    if (match) totals.push(invoiceAmount(match[1]!));
  }
  function unique(values: string[]) {
    return new Set(values).size === 1 ? values[0]! : "";
  }
  const ids = tokens.filter(t => t.length <= 64 && /\d/.test(t));
  return {
    id: fallback.id || unique(ids.filter(t => /^(?:INV|NS|CD|RV|BILL)[-_A-Z0-9]+$/i.test(t))),
    reference: fallback.reference || unique(ids.filter(t => /^(?:ORD|OR|REF|SET)[-_A-Z0-9]+$/i.test(t))),
    date: fallback.date || unique(tokens.filter(invoiceDate)),
    amount: fallback.amount || unique(totals),
  };
}

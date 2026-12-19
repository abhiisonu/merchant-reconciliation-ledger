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

export function validInvoice(form: typeof blank) {
  return (
    /^[\w-]{1,64}$/.test(form.id) &&
    /^[\w-]{1,64}$/.test(form.reference) &&
    /^\d{4}-\d{2}-\d{2}$/.test(form.date) &&
    /[1-9]/.test(form.amount) &&
    /^(?:[1-9]\d{0,11}|0)(?:\.\d{1,2})?$/.test(form.amount)
  );
}

export function extractFieldsFromWords(
  words: Page["words"],
  fallback: typeof blank,
): typeof blank {
  const tokens = words.map((w) => w.text.trim());
  const joined = tokens.join(" ");
  const foundId =
    tokens.find((t) => /^(?:INV|NS|CD|RV|BILL)[-_A-Z0-9]{2,}$/i.test(t)) ?? fallback.id;
  const foundRef =
    tokens.find((t) => /^(?:ORD|OR|REF|SET)[-_A-Z0-9]{2,}$/i.test(t)) ?? fallback.reference;
  const foundDate = tokens.find((t) => /^\d{4}-\d{2}-\d{2}$/.test(t)) ?? fallback.date;
  const amtMatch = /(?:INR|Total|Rs\.?)\s*([1-9]\d*(?:\.\d{1,2})?)/i.exec(joined);
  const foundAmt = amtMatch?.[1] ?? fallback.amount;
  return { id: foundId, reference: foundRef, date: foundDate, amount: foundAmt };
}

const GSTIN_CHARSET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const GSTIN_PATTERN = /^[0-3][0-9][A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export function computeGstinCheckDigit(prefix14: string): string {
  const upper = prefix14.toUpperCase();
  if (upper.length !== 14) throw new RangeError("GSTIN prefix must be 14 characters");
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const code = GSTIN_CHARSET.indexOf(upper[i]!);
    if (code < 0) throw new Error(`Invalid GSTIN character at index ${i}`);
    const factor = i % 2 === 0 ? 1 : 2;
    const product = code * factor;
    sum += Math.floor(product / 36) + (product % 36);
  }
  const checkCode = (36 - (sum % 36)) % 36;
  return GSTIN_CHARSET[checkCode]!;
}

export function validateGstin(raw: string): {
  gstin: string;
  valid: boolean;
  stateCode: string | null;
  reason?: string;
} {
  const gstin = raw.trim().toUpperCase();
  if (!GSTIN_PATTERN.test(gstin)) {
    return { gstin, valid: false, stateCode: null, reason: "Invalid GSTIN format" };
  }
  const stateNum = Number(gstin.slice(0, 2));
  if (stateNum < 1 || stateNum > 38) {
    return { gstin, valid: false, stateCode: gstin.slice(0, 2), reason: "Invalid state code" };
  }
  const expected = computeGstinCheckDigit(gstin.slice(0, 14));
  if (gstin[14] !== expected) {
    return {
      gstin,
      valid: false,
      stateCode: gstin.slice(0, 2),
      reason: `Checksum mismatch (expected ${expected})`,
    };
  }
  return { gstin, valid: true, stateCode: gstin.slice(0, 2) };
}

export function extractGstinsFromText(text: string): ReturnType<typeof validateGstin>[] {
  const matches = text.toUpperCase().match(/\b[0-3][0-9][A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/g) ?? [];
  const seen = new Set<string>();
  const results: ReturnType<typeof validateGstin>[] = [];
  for (const m of matches) {
    if (seen.has(m)) continue;
    seen.add(m);
    results.push(validateGstin(m));
  }
  return results;
}

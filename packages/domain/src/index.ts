export const MAX_PAISE = 9_223_372_036_854_775_807n;

export function parsePaise(input: string): bigint {
  if (!/^(0|[1-9][0-9]*)$/.test(input)) throw new Error("Invalid paise string");
  const value = BigInt(input);
  if (value > MAX_PAISE) throw new RangeError("Paise amount out of range");
  return value;
}

export function parseInr(input: string): bigint {
  if (!/^(0|[1-9][0-9]*)(\.[0-9]{2})?$/.test(input)) throw new Error("Invalid INR string");
  const [rupees, fraction = "00"] = input.split(".");
  const value = BigInt(rupees!) * 100n + BigInt(fraction);
  if (value > MAX_PAISE) throw new RangeError("INR amount out of range");
  return value;
}

export function formatInr(value: bigint): string {
  if (value < 0n || value > MAX_PAISE) throw new RangeError("Paise amount out of range");
  return `${value / 100n}.${(value % 100n).toString().padStart(2, "0")}`;
}

export function paiseJson(value: bigint): string {
  if (value < 0n || value > MAX_PAISE) throw new RangeError("Paise amount out of range");
  return value.toString();
}

export * from "./accounting.js";
export * from "./anomaly.js";
export * from "./bloom.js";
export * from "./csv.js";
export * from "./graphMatching.js";
export * from "./gstin.js";
export * from "./merkle.js";
export * from "./reconciliation.js";
export * from "./stateMachine.js";

// The trial balance uses positive debits and negative credits.
export function creditBalance(netPaise: string): string {
  return String(-BigInt(netPaise));
}

export function difference(statement: string, posted: string): string {
  return String(BigInt(statement) - BigInt(posted));
}

export function journalTotals(legs: readonly (readonly [string, string])[]) {
  let debit = 0n;
  let credit = 0n;
  for (const [, raw] of legs) {
    const value = BigInt(raw);
    if (value > 0n) debit += value;
    else credit -= value;
  }
  return { debit, credit, balanced: debit > 0n && debit === credit };
}

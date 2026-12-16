import { MAX_PAISE } from "./index.js";

export interface JournalLeg {
  account: string;
  amount: bigint;
}

export function validateBalancedJournal(legs: JournalLeg[]): void {
  if (legs.length < 2) {
    throw new Error("Journal must have at least 2 legs");
  }
  const seenAccounts = new Set<string>();
  let sum = 0n;
  for (const leg of legs) {
    const account = leg.account?.trim();
    if (!account) {
      throw new Error("Journal leg account is required");
    }
    if (seenAccounts.has(account)) {
      throw new Error(`Duplicate account leg "${account}"; combine amounts per account`);
    }
    seenAccounts.add(account);
    if (leg.amount === 0n) {
      throw new Error(`Journal leg for ${account} cannot be zero`);
    }
    const abs = leg.amount < 0n ? -leg.amount : leg.amount;
    if (abs > MAX_PAISE) {
      throw new RangeError("Journal leg amount exceeds MAX_PAISE");
    }
    sum += leg.amount;
  }
  if (sum !== 0n) {
    throw new Error(`Journal is unbalanced: net sum is ${sum.toString()} paise`);
  }
}

export function buildInvoiceLegs(amountPaise: bigint): JournalLeg[] {
  if (amountPaise <= 0n) throw new RangeError("Amount must be positive");
  const legs: JournalLeg[] = [
    { account: "Receivables", amount: amountPaise },
    { account: "Revenue", amount: -amountPaise },
  ];
  validateBalancedJournal(legs);
  return legs;
}

export function buildReceiptLegs(amountPaise: bigint): JournalLeg[] {
  if (amountPaise <= 0n) throw new RangeError("Amount must be positive");
  const legs: JournalLeg[] = [
    { account: "Gateway clearing", amount: amountPaise },
    { account: "Unapplied receipts", amount: -amountPaise },
  ];
  validateBalancedJournal(legs);
  return legs;
}

export function buildAllocationLegs(amountPaise: bigint): JournalLeg[] {
  if (amountPaise <= 0n) throw new RangeError("Amount must be positive");
  const legs: JournalLeg[] = [
    { account: "Unapplied receipts", amount: amountPaise },
    { account: "Receivables", amount: -amountPaise },
  ];
  validateBalancedJournal(legs);
  return legs;
}

export function buildUnallocationLegs(amountPaise: bigint): JournalLeg[] {
  if (amountPaise <= 0n) throw new RangeError("Amount must be positive");
  const legs: JournalLeg[] = [
    { account: "Receivables", amount: amountPaise },
    { account: "Unapplied receipts", amount: -amountPaise },
  ];
  validateBalancedJournal(legs);
  return legs;
}

export function buildSettlementLegs(
  grossPaise: bigint,
  feePaise: bigint,
): JournalLeg[] {
  if (feePaise < 0n || feePaise >= grossPaise) {
    throw new RangeError("Settlement fee must be >= 0 and < gross");
  }
  const netPaise = grossPaise - feePaise;
  const legs: JournalLeg[] = [
    { account: "Bank", amount: netPaise },
    { account: "Gateway clearing", amount: -grossPaise },
  ];
  if (feePaise > 0n) {
    legs.push({ account: "Processing fees", amount: feePaise });
  }
  validateBalancedJournal(legs);
  return legs;
}

export function buildReversalLegs(originalLegs: JournalLeg[]): JournalLeg[] {
  const reversed = originalLegs.map((l) => ({
    account: l.account,
    amount: -l.amount,
  }));
  validateBalancedJournal(reversed);
  return reversed;
}

export function buildAdjustmentLegs(
  debitAccount: string,
  creditAccount: string,
  amountPaise: bigint,
): JournalLeg[] {
  if (debitAccount === creditAccount) {
    throw new Error("Adjustment debit and credit accounts must differ");
  }
  if (amountPaise <= 0n) {
    throw new RangeError("Adjustment amount must be positive");
  }
  const legs: JournalLeg[] = [
    { account: debitAccount, amount: amountPaise },
    { account: creditAccount, amount: -amountPaise },
  ];
  validateBalancedJournal(legs);
  return legs;
}

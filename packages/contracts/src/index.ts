import { z } from "zod";

// Mirror PostgreSQL's signed bigint boundary at the JSON validation layer.
const MAX_PAISE = 9_223_372_036_854_775_807n;
const inRange = (value: string) => {
  if (!/^-?\d{1,19}$/.test(value)) return false;
  const amount = BigInt(value);
  return amount >= -MAX_PAISE && amount <= MAX_PAISE;
};

export const paiseStringSchema = z
  .string()
  .regex(/^(0|[1-9]\d{0,18})$/, "Must be a non-negative integer paise string")
  .refine(inRange, "Paise amount out of range");

export const signedPaiseStringSchema = z
  .string()
  .regex(/^-?(0|[1-9]\d{0,18})$/, "Must be a signed integer paise string")
  .refine(inRange, "Paise amount out of range");

export const positivePaiseStringSchema = z
  .string()
  .regex(/^[1-9]\d{0,18}$/, "Must be a positive integer paise string")
  .refine(inRange, "Paise amount out of range");

export const isoDateSchema = z.iso.date().refine(value => !value.startsWith("0000"), "Must be a valid calendar date");

export const identifierSchema = z
  .string()
  .regex(/^[\w-]{1,64}$/, "Alphanumeric, underscore, or hyphen (1-64 chars)");

export const evidenceKindSchema = z.enum(["invoice", "payment", "payout", "bank"]);
export type EvidenceKind = z.infer<typeof evidenceKindSchema>;

export const roleSchema = z.enum(["admin", "analyst", "auditor"]);
export type Role = z.infer<typeof roleSchema>;

export const accountTypeSchema = z.enum([
  "asset",
  "liability",
  "equity",
  "revenue",
  "expense",
]);
export type AccountType = z.infer<typeof accountTypeSchema>;

export const normalBalanceSchema = z.enum(["debit", "credit"]);
export type NormalBalance = z.infer<typeof normalBalanceSchema>;

export const cursorQuerySchema = z.object({
  cursor: z.string().max(128).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  search: z.string().max(100).optional(),
});
export type CursorQuery = z.infer<typeof cursorQuerySchema>;

// Base64url JSON contains a bigint ID and up to 80 escaped account characters.
export const journalCursorQuerySchema = cursorQuerySchema.extend({
  cursor: z.string().max(768).optional(),
});

export interface CursorPage<T> {
  items: T[];
  nextCursor: string | null;
  hasMore: boolean;
}

export const loginRequestSchema = z.object({
  login: z.string().min(1).max(50),
  password: z.string().min(1).max(200),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

export interface SessionUser {
  login: string;
  tenant: string;
  role: Role;
}

export const createAccountSchema = z.object({
  code: z.string().regex(/^[A-Z0-9_-]{2,24}$/),
  name: z.string().trim().min(2).max(80),
  accountType: accountTypeSchema,
  normalBalance: normalBalanceSchema,
});
export type CreateAccountRequest = z.infer<typeof createAccountSchema>;

export interface AccountDto {
  id: string;
  code: string;
  name: string;
  accountType: AccountType;
  normalBalance: NormalBalance;
  isSystem: boolean;
  balancePaise: string;
  createdAt: string;
}

export const journalLegInputSchema = z.object({
  account: z.string().trim().min(1).max(80),
  amountPaise: signedPaiseStringSchema.refine((v) => v !== "0" && v !== "-0", "Leg cannot be zero"),
});

export const postJournalSchema = z.object({
  source: z.string().trim().min(1).max(120),
  bookedOn: isoDateSchema,
  eventType: z.string().trim().min(1).max(64).default("manual"),
  legs: z.array(journalLegInputSchema).min(2).max(32),
});
export type PostJournalRequest = z.infer<typeof postJournalSchema>;

export const reverseJournalSchema = z.object({
  key: z.string().trim().min(1).max(120),
  reason: z.string().trim().min(3).max(200),
});
export type ReverseJournalRequest = z.infer<typeof reverseJournalSchema>;

export interface JournalLineDto {
  journalId: string;
  source: string;
  eventType: string;
  bookedOn: string;
  createdAt: string;
  account: string;
  amountPaise: string;
}

export interface TrialBalanceRowDto {
  account: string;
  code: string;
  accountType: AccountType;
  debitPaise: string;
  creditPaise: string;
  netBalancePaise: string;
}

export interface InvoiceDto {
  id: string;
  externalId: string;
  reference: string;
  businessDate: string;
  amountPaise: string;
  allocatedPaise: string;
  remainingPaise: string;
  status: "open" | "partially_paid" | "paid" | "reversed";
}

export interface PaymentDto {
  id: string;
  externalId: string;
  reference: string;
  businessDate: string;
  amountPaise: string;
  allocatedPaise: string;
  unallocatedPaise: string;
  status: "unallocated" | "partially_allocated" | "allocated" | "reversed";
}

export const allocatePaymentSchema = z.object({
  paymentId: z.string().min(1),
  allocations: z
    .array(
      z.object({
        invoiceId: z.string().min(1),
        amountPaise: positivePaiseStringSchema,
      }),
    )
    .min(1)
    .max(50),
});
export type AllocatePaymentRequest = z.infer<typeof allocatePaymentSchema>;

export const adjustmentRequestSchema = z.object({
  account: z.string().trim().min(1).max(80),
  counterAccount: z.string().trim().min(1).max(80),
  amountPaise: positivePaiseStringSchema,
  bookedOn: isoDateSchema,
  reason: z.string().trim().min(5).max(240),
});
export type AdjustmentRequest = z.infer<typeof adjustmentRequestSchema>;

export const importCsvSchema = z.object({
  csv: z.string().max(2_000_000),
  filename: z.string().trim().min(1).max(120).default("upload.csv"),
  autoReconcile: z.boolean().default(true),
});
export type ImportCsvRequest = z.infer<typeof importCsvSchema>;

export interface ImportBatchDto {
  id: string;
  filename: string;
  fileHash: string;
  totalRows: number;
  insertedRows: number;
  duplicateRows: number;
  errorRows: number;
  status: "completed" | "completed_with_errors" | "failed" | "rolled_back";
  actor: string;
  createdAt: string;
}

export interface MatchProposalDto {
  id: string;
  key: string;
  ruleId: string;
  ruleVersion: string;
  title: string;
  explanation: string;
  confidence: "exact" | "deterministic" | "grouped" | "ambiguous";
  date: string;
  evidence: string[];
  discrepancyPaise: string;
  legs: [string, string][];
  status: "pending" | "approved" | "rejected" | "stale";
}

export interface ExceptionDto {
  id: string;
  record: string;
  kind: string;
  category: string;
  reason: string;
  status: "open" | "resolved" | "ignored";
  resolutionNote: string | null;
  createdAt: string;
}

export interface ReconciliationRunDto {
  id: string;
  status: "completed" | "failed";
  triggeredBy: string;
  proposalsCreated: number;
  exceptionsCreated: number;
  ambiguousCount: number;
  durationMs: number;
  createdAt: string;
}

export interface BackgroundJobDto {
  id: string;
  jobType: string;
  status: "queued" | "running" | "completed" | "dead_letter";
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface IntegrityCheckDto {
  name: string;
  passed: boolean;
  detail: string;
}

export interface IntegrityReportDto {
  healthy: boolean;
  checkedAt: string;
  checks: IntegrityCheckDto[];
}

export interface AuditEventDto {
  id: string;
  key: string;
  outcome: string;
  actor: string;
  createdAt: string;
  chainIndex: string;
  lamportTs: string;
  prevHash: string;
  entryHash: string;
  detail: Record<string, unknown>;
}

export interface OutboxEventDto {
  id: string;
  topic: string;
  aggregateType: string;
  aggregateId: string;
  status: "pending" | "delivered" | "dead_letter";
  attempts: number;
  maxAttempts: number;
  deliveryDigest: string | null;
  lastError: string | null;
  createdAt: string;
  deliveredAt: string | null;
}

export interface WorkerHeartbeatDto {
  workerId: string;
  concurrency: number;
  processedTotal: string;
  failedTotal: string;
  outboxRelayedTotal: string;
  startedAt: string;
  lastHeartbeatAt: string;
}

export interface OperationsTelemetryDto {
  circuitState: "CLOSED" | "OPEN" | "HALF_OPEN";
  txRetriesTotal: Record<string, number>;
  txFailuresTotal: number;
  workers: WorkerHeartbeatDto[];
  outboxCounts: {
    pending: number;
    delivered: number;
    deadLetter: number;
  };
  recentOutbox: OutboxEventDto[];
  latestMerkleCheckpoint: {
    leafCount: number;
    merkleRoot: string;
    maxLamportTs: string;
    createdAt: string;
  } | null;
}

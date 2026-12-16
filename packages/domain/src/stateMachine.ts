export type InvoiceStatus = "open" | "partially_paid" | "paid" | "reversed";
export type PaymentStatus = "unallocated" | "partially_allocated" | "allocated" | "reversed";
export type ProposalStatus = "pending" | "approved" | "rejected" | "stale";
export type JobStatus = "queued" | "running" | "completed" | "dead_letter";

export const INVOICE_TRANSITIONS: Record<InvoiceStatus, readonly InvoiceStatus[]> = {
  open: ["partially_paid", "paid", "reversed"],
  partially_paid: ["open", "partially_paid", "paid"],
  paid: ["open", "partially_paid"],
  reversed: [],
};

export const PAYMENT_TRANSITIONS: Record<PaymentStatus, readonly PaymentStatus[]> = {
  unallocated: ["partially_allocated", "allocated", "reversed"],
  partially_allocated: ["unallocated", "partially_allocated", "allocated"],
  allocated: ["unallocated", "partially_allocated"],
  reversed: [],
};

export const PROPOSAL_TRANSITIONS: Record<ProposalStatus, readonly ProposalStatus[]> = {
  pending: ["approved", "rejected", "stale"],
  approved: [],
  rejected: [],
  stale: [],
};

export const JOB_TRANSITIONS: Record<JobStatus, readonly JobStatus[]> = {
  queued: ["running"],
  running: ["completed", "queued", "dead_letter"],
  completed: [],
  dead_letter: ["queued"],
};

export function canTransition<S extends string>(
  table: Record<S, readonly S[]>,
  from: S,
  to: S,
): boolean {
  return table[from].includes(to);
}

export function assertTransition<S extends string>(
  entityName: string,
  table: Record<S, readonly S[]>,
  from: S,
  to: S,
): void {
  if (!canTransition(table, from, to)) {
    throw new Error(`Illegal ${entityName} state transition: ${from} -> ${to}`);
  }
}

export interface FlowPayment {
  id: string;
  unallocatedPaise: bigint;
  compatibleInvoiceIds: string[];
}

export interface FlowInvoice {
  id: string;
  remainingPaise: bigint;
}

export interface FlowAllocationEdge {
  paymentId: string;
  invoiceId: string;
  amountPaise: bigint;
}

export type BipartiteFlowResult =
  | { kind: "empty" }
  | { kind: "unique"; totalFlow: bigint; edges: FlowAllocationEdge[] }
  | { kind: "ambiguous"; totalFlow: bigint; reason: string };

interface ResidualEdge {
  to: number;
  rev: number;
  cap: bigint;
  isForwardPayToInv?: boolean;
  paymentId?: string;
  invoiceId?: string;
}

/**
 * Edmonds-Karp Max-Flow solver over exact bigint capacities for Multi-Payment x Multi-Invoice
 * allocation. Also checks the residual graph for zero-cost alternating cycles among saturated
 * payment-invoice pairs to prove allocation uniqueness vs. mathematical ambiguity.
 */
export function solveBipartiteAllocationFlow(
  payments: FlowPayment[],
  invoices: FlowInvoice[],
): BipartiteFlowResult {
  if (payments.length === 0 || invoices.length === 0) return { kind: "empty" };

  // Node indexing: 0 = source, 1..P = payments, P+1..P+I = invoices, P+I+1 = sink
  const P = payments.length;
  const I = invoices.length;
  const SOURCE = 0;
  const SINK = P + I + 1;
  const V = SINK + 1;

  const adj: ResidualEdge[][] = Array.from({ length: V }, () => []);
  const invIndex = new Map<string, number>();
  for (let j = 0; j < I; j++) {
    invIndex.set(invoices[j]!.id, P + 1 + j);
  }

  function addEdge(
    from: number,
    to: number,
    cap: bigint,
    meta?: { isForwardPayToInv: boolean; paymentId: string; invoiceId: string },
  ) {
    const fwd: ResidualEdge = {
      to,
      rev: adj[to]!.length,
      cap,
      ...meta,
    };
    const bwd: ResidualEdge = {
      to: from,
      rev: adj[from]!.length,
      cap: 0n,
    };
    adj[from]!.push(fwd);
    adj[to]!.push(bwd);
  }

  for (let i = 0; i < P; i++) {
    const pay = payments[i]!;
    if (pay.unallocatedPaise <= 0n) continue;
    addEdge(SOURCE, 1 + i, pay.unallocatedPaise);
    for (const invId of new Set(pay.compatibleInvoiceIds)) {
      const jNode = invIndex.get(invId);
      if (jNode !== undefined) {
        addEdge(1 + i, jNode, pay.unallocatedPaise, {
          isForwardPayToInv: true,
          paymentId: pay.id,
          invoiceId: invId,
        });
      }
    }
  }

  for (let j = 0; j < I; j++) {
    const inv = invoices[j]!;
    if (inv.remainingPaise > 0n) {
      addEdge(P + 1 + j, SINK, inv.remainingPaise);
    }
  }

  // Edmonds-Karp BFS shortest augmenting paths
  let maxFlow = 0n;
  while (true) {
    const parentNode = new Int32Array(V).fill(-1);
    const parentEdge = new Int32Array(V).fill(-1);
    const queue: number[] = [SOURCE];
    parentNode[SOURCE] = SOURCE;

    let head = 0;
    while (head < queue.length && parentNode[SINK] === -1) {
      const u = queue[head++]!;
      const edges = adj[u]!;
      for (let ei = 0; ei < edges.length; ei++) {
        const e = edges[ei]!;
        if (parentNode[e.to] === -1 && e.cap > 0n) {
          parentNode[e.to] = u;
          parentEdge[e.to] = ei;
          queue.push(e.to);
        }
      }
    }

    if (parentNode[SINK] === -1) break;

    let push: bigint | null = null;
    for (let v = SINK; v !== SOURCE; v = parentNode[v]!) {
      const u = parentNode[v]!;
      const e = adj[u]![parentEdge[v]!]!;
      if (push === null || e.cap < push) push = e.cap;
    }

    const delta = push ?? 0n;
    if (delta <= 0n) break;

    for (let v = SINK; v !== SOURCE; v = parentNode[v]!) {
      const u = parentNode[v]!;
      const e = adj[u]![parentEdge[v]!]!;
      e.cap -= delta;
      adj[v]![e.rev]!.cap += delta;
    }
    maxFlow += delta;
  }

  if (maxFlow === 0n) return { kind: "empty" };

  // A second maximum flow exists iff the residual network has a cycle
  // other than traversing one edge in both directions. Include source and
  // sink: slack can change which payment or invoice receives an allocation.
  if (hasAlternativeFlow(adj)) {
    return {
      kind: "ambiguous",
      totalFlow: maxFlow,
      reason: "Multiple valid allocation assignments achieve identical maximum flow",
    };
  }

  const resultEdges: FlowAllocationEdge[] = [];
  for (let i = 0; i < P; i++) {
    for (const e of adj[1 + i]!) {
      if (!e.isForwardPayToInv || !e.paymentId || !e.invoiceId) continue;
      const used = adj[e.to]![e.rev]!.cap;
      if (used > 0n) {
        resultEdges.push({
          paymentId: e.paymentId,
          invoiceId: e.invoiceId,
          amountPaise: used,
        });
      }
    }
  }

  return { kind: "unique", totalFlow: maxFlow, edges: resultEdges };
}

function hasAlternativeFlow(adj: ResidualEdge[][]): boolean {
  // Contract edges with residual capacity in both directions. Each such
  // component must be a tree, otherwise it already contains a real cycle.
  const parent = adj.map((_, i) => i);
  function root(i: number): number {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  }
  for (const [u, edges] of adj.entries()) {
    for (const e of edges) {
      if (u >= e.to || !e.cap || !adj[e.to]![e.rev]!.cap) continue;
      const a = root(u);
      const b = root(e.to);
      if (a === b) return true;
      parent[a] = b;
    }
  }

  // A directed cycle (including a self-loop) after contraction gives
  // a circulation that can shift at least one paise without changing flow.
  const outgoing: number[][] = adj.map(() => []);
  const degree = new Int32Array(adj.length);
  for (const [u, edges] of adj.entries()) {
    for (const e of edges) {
      if (!e.cap || adj[e.to]![e.rev]!.cap) continue;
      const v = root(e.to);
      outgoing[root(u)]!.push(v);
      degree[v]!++;
    }
  }
  const queue = parent.flatMap((_, i) => degree[i] === 0 ? [i] : []);
  for (const u of queue) {
    for (const v of outgoing[u]!) {
      if (--degree[v]! === 0) queue.push(v);
    }
  }
  return queue.length !== adj.length;
}

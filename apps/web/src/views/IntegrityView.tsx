import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { invalidateKeys } from "../lib/queryKeys";
import { AlertTriangle, CheckCircle2, RefreshCw, ShieldCheck } from "lucide-react";
import { apiFetch } from "../lib/api.js";

interface IntegrityReport {
  healthy: boolean;
  checkedAt: string;
  checks: { name: string; passed: boolean; detail: string }[];
}

interface MerkleSnapshot {
  leafCount: number;
  merkleRoot: string;
  maxLamportTs: string;
  verified: boolean;
}

interface OperationsTelemetry {
  circuitState: "CLOSED" | "OPEN" | "HALF_OPEN";
  txRetriesTotal?: Record<string, number>;
  txFailuresTotal?: number;
  workers: {
    workerId: string;
    concurrency: number;
    processedTotal: string;
    failedTotal: string;
    outboxRelayedTotal: string;
    lastHeartbeatAt: string;
  }[];
  outboxCounts: { pending: number; delivered: number; deadLetter: number };
  latestMerkleCheckpoint: {
    leafCount: number;
    merkleRoot: string;
    maxLamportTs: string;
    createdAt: string;
  } | null;
}

export default function IntegrityView({
  onNotify,
  readOnly,
}: {
  onNotify: (msg: string, isError?: boolean) => void;
  readOnly: boolean;
}) {
  const qc = useQueryClient();
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["integrity"],
    queryFn: ({ signal }) => apiFetch<IntegrityReport>("integrity", { signal }),
  });

  const merkle = useQuery({
    queryKey: ["audit-merkle-summary"],
    queryFn: ({ signal }) => apiFetch<MerkleSnapshot>("audit/merkle", { signal }),
  });

  const telemetry = useQuery({
    queryKey: ["operations-telemetry"],
    queryFn: ({ signal }) => apiFetch<OperationsTelemetry>("operations/telemetry", { signal }),
    refetchInterval: 5000,
  });

  const checkpointMut = useMutation({
    mutationFn: () => apiFetch<MerkleSnapshot>("audit/merkle/checkpoint", { body: {} }),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ["operations-telemetry"] });
      onNotify(`Persisted Merkle checkpoint (${res.leafCount} leaves)`);
    },
    onError: (e: Error) => onNotify(e.message, true),
  });

  return (
    <>
      <div className="page-header">
        <div>
          <h2 className="page-title">Integrity checks</h2>
          <span className="page-sub">
            Check ledger balances, audit proofs and worker health.
          </span>
        </div>
        <div className="row-gap">
          {!readOnly && (
            <button
              className="btn"
              disabled={checkpointMut.isPending}
              onClick={() => checkpointMut.mutate()}
            >
              <ShieldCheck size={14} /> Persist Merkle Checkpoint
            </button>
          )}
          <button
            className="btn"
            onClick={() => void invalidateKeys(qc, ["integrity", "audit-merkle-summary", "operations-telemetry"])}
          >
            <RefreshCw size={14} /> Re-verify Now
          </button>
        </div>
      </div>

      {isError ? (
        <div className="card row-between" role="alert">
          <span style={{ color: "var(--danger)" }}>Could not run invariant checks.</span>
          <button className="btn btn-sm" onClick={() => void refetch()}>Retry</button>
        </div>
      ) : isLoading || !data ? (
        <div className="card">Running invariant checks…</div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="card row-between">
            <div className="row-gap">
              {data.healthy ? (
                <span className="badge badge-success">
                  <CheckCircle2 size={14} /> Ledger Integrity Verified
                </span>
              ) : (
                <span className="badge badge-danger">
                  <AlertTriangle size={14} /> Integrity Violation Detected
                </span>
              )}
            </div>
            <span className="mono" style={{ fontSize: 12, color: "var(--text-subtle)" }}>
              Checked at {new Date(data.checkedAt).toLocaleString()}
            </span>
          </div>

          <div className="grid-2">
            {merkle.isError && (
              <div className="card" role="alert">
                <strong>Merkle Audit Root unavailable</strong>
                <p style={{ margin: "6px 0 0", color: "var(--text-muted)" }}>{merkle.error.message}</p>
              </div>
            )}
            {merkle.data && (
              <div className="card">
                <div className="row-between" style={{ marginBottom: 8 }}>
                  <strong>Merkle Audit Root &amp; Lamport Clock</strong>
                  <span className={`badge ${merkle.data.verified ? "badge-success" : "badge-danger"}`}>
                    {merkle.data.leafCount} leaves · L{merkle.data.maxLamportTs}
                  </span>
                </div>
                <div className="mono" style={{ fontSize: 12.5, wordBreak: "break-all" }}>
                  {merkle.data.merkleRoot}
                </div>
                {telemetry.data?.latestMerkleCheckpoint && (
                  <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 8 }}>
                    Last checkpoint:{" "}
                    <span className="mono">
                      {telemetry.data.latestMerkleCheckpoint.merkleRoot.slice(0, 18)}… (L
                      {telemetry.data.latestMerkleCheckpoint.maxLamportTs})
                    </span>
                  </div>
                )}
              </div>
            )}

            {telemetry.data && (
              <div className="card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div className="row-between">
                  <strong>Runtime &amp; Outbox Telemetry</strong>
                  <span
                    className={`badge ${
                      telemetry.data.circuitState === "CLOSED" ? "badge-success" : "badge-danger"
                    }`}
                  >
                    Circuit: {telemetry.data.circuitState}
                  </span>
                </div>
                <div style={{ fontSize: 13.5, color: "var(--text-muted)" }}>
                  Outbox — Delivered: <strong>{telemetry.data.outboxCounts.delivered}</strong> · Pending:{" "}
                  <strong>{telemetry.data.outboxCounts.pending}</strong>
                  {telemetry.data.txRetriesTotal && (
                    <>
                      {" "}· Retries:{" "}
                      <span className="mono">
                        {telemetry.data.txRetriesTotal["40P01"] ?? 0}/{telemetry.data.txRetriesTotal["40001"] ?? 0}
                      </span>
                    </>
                  )}
                </div>
                {telemetry.data.workers.map((w) => (
                  <div key={w.workerId} className="row-between" style={{ fontSize: 13 }}>
                    <span className="mono">
                      {w.workerId} (c={w.concurrency})
                    </span>
                    <span className="mono" style={{ color: "var(--text-subtle)" }}>
                      jobs={w.processedTotal} · outbox={w.outboxRelayedTotal}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="card" style={{ padding: 0, overflow: "hidden" }}>
            <div
              className="row-between"
              style={{
                padding: "11px 18px",
                background: "var(--bg-subtle)",
                borderBottom: "1px solid var(--border)",
                fontSize: 12,
                fontWeight: 600,
                textTransform: "uppercase",
                letterSpacing: "0.04em",
                color: "var(--text-subtle)",
              }}
            >
              <span>Invariant Check &amp; Verification Evidence</span>
              <span>Status</span>
            </div>
            {data.checks.map((c, idx) => (
              <div
                key={c.name}
                className="row-between"
                style={{
                  padding: "13px 18px",
                  borderTop: idx > 0 ? "1px solid var(--border)" : "none",
                }}
              >
                <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
                  {c.passed ? (
                    <CheckCircle2 size={15} style={{ color: "var(--success)", marginTop: 2, flexShrink: 0 }} />
                  ) : (
                    <AlertTriangle size={15} style={{ color: "var(--danger)", marginTop: 2, flexShrink: 0 }} />
                  )}
                  <div>
                    <div className="mono" style={{ fontWeight: 600, fontSize: 13.5 }}>{c.name}</div>
                    <div style={{ fontSize: 13.5, color: "var(--text-muted)", marginTop: 2 }}>{c.detail}</div>
                  </div>
                </div>
                <span className={`badge ${c.passed ? "badge-success" : "badge-danger"}`}>
                  {c.passed ? "Verified" : "Failed"}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

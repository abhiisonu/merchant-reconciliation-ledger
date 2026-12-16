import { useState } from "react";
import { formatInr } from "../lib/api.js";

interface AccountBar {
  code: string;
  account: string;
  netBalancePaise: string;
}

export function CashflowChart({ rows }: { rows: AccountBar[] }) {
  const [hoveredCode, setHoveredCode] = useState<string | null>(null);

  if (rows.length === 0) {
    return <div className="empty-state">No posted ledger movements yet.</div>;
  }

  const parsed = rows.map((r) => {
    const net = BigInt(r.netBalancePaise);
    return {
      ...r,
      net,
      debit: net > 0n ? net : 0n,
      credit: net < 0n ? -net : 0n,
    };
  });

  const totalDebit = parsed.reduce((s, r) => s + r.debit, 0n);
  const totalCredit = parsed.reduce((s, r) => s + r.credit, 0n);
  const maxAbs = parsed.reduce((m, r) => {
    const abs = r.debit > 0n ? r.debit : r.credit;
    return abs > m ? abs : m;
  }, 1n);
  const hovered = parsed.find((r) => r.code === hoveredCode) ?? null;

  const pctOf = (part: bigint, whole: bigint): string => {
    if (whole <= 0n || part <= 0n) return "0.0%";
    const tenths = Number((part * 1000n) / whole);
    return `${(tenths / 10).toFixed(1)}%`;
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div className="balance-chart" role="group" aria-label="Net balances by account"
        style={{
          border: "1px solid var(--border)",
          borderRadius: 10,
          padding: "12px 14px",
          display: "flex",
          flexDirection: "column",
          gap: 6,
        }}
      >
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "var(--balance-columns)",
            gap: 12,
            fontSize: 12,
            fontWeight: 600,
            color: "var(--text-subtle)",
            textTransform: "uppercase",
            letterSpacing: "0.04em",
            paddingBottom: 6,
            borderBottom: "1px solid var(--border)",
          }}
        >
          <span>Account</span>
          <div className="balance-bars" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            <span style={{ textAlign: "right" }}>← Debits</span>
            <span>Credits →</span>
          </div>
          <span style={{ textAlign: "right" }}>Net Position</span>
        </div>

        {parsed.map((r) => {
          const abs = r.debit > 0n ? r.debit : r.credit;
          const widthPct = maxAbs > 0n && abs > 0n ? Math.max(3, Number((abs * 100n) / maxAbs)) : 0;
          const active = hoveredCode === r.code;
          return (
            <div
              key={r.code}
              tabIndex={0}
              title={r.account}
              onFocus={() => setHoveredCode(r.code)}
              onBlur={() => setHoveredCode(null)}
              onMouseEnter={() => setHoveredCode(r.code)}
              onMouseLeave={() => setHoveredCode(null)}
              style={{
                display: "grid",
                gridTemplateColumns: "var(--balance-columns)",
                gap: 12,
                alignItems: "center",
                padding: "6px 4px",
                borderRadius: 6,
                background: active ? "var(--bg-hover)" : "transparent",
              }}
            >
              <div style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 13.5 }}>
                <span className="mono" style={{ color: "var(--text-subtle)", marginRight: 6 }}>{r.code}</span>
                <span style={{ fontWeight: 500 }}>{r.account}</span>
              </div>

              <div className="balance-bars" style={{ display: "grid", gridTemplateColumns: "1fr 1px 1fr", alignItems: "center", height: 18 }}>
                <div style={{ display: "flex", justifyContent: "flex-end", paddingRight: 4 }}>
                  {r.debit > 0n && (
                    <div
                      style={{
                        height: 8,
                        width: `${widthPct}%`,
                        borderRadius: "999px 0 0 999px",
                        background: "var(--text)",
                        opacity: active ? 1 : 0.82,
                      }}
                    />
                  )}
                </div>
                <div style={{ width: 1, height: "100%", background: "var(--border-strong)" }} />
                <div style={{ display: "flex", justifyContent: "flex-start", paddingLeft: 4 }}>
                  {r.credit > 0n && (
                    <div
                      style={{
                        height: 8,
                        width: `${widthPct}%`,
                        borderRadius: "0 999px 999px 0",
                        background: "var(--info)",
                        opacity: active ? 1 : 0.85,
                      }}
                    />
                  )}
                </div>
              </div>

              <div style={{ textAlign: "right", fontSize: 13 }} className="mono">
                {formatInr(String(abs))}{" "}
                <span style={{ color: "var(--text-subtle)", fontSize: 11.5 }}>
                  {r.net === 0n ? "" : r.debit > 0n ? "DR" : "CR"}
                </span>
              </div>
            </div>
          );
        })}
      </div>

      <div className="row-between" style={{ fontSize: 13, color: "var(--text-muted)" }}>
        {hovered ? (
          <>
            <span>
              <strong>{hovered.code} · {hovered.account}</strong>
            </span>
            <span className="mono">
              {hovered.debit > 0n
                ? `${pctOf(hovered.debit, totalDebit)} of Debits`
                : hovered.credit > 0n
                  ? `${pctOf(hovered.credit, totalCredit)} of Credits`
                  : "Zero balance"}
            </span>
          </>
        ) : (
          <>
            <span className={totalDebit === totalCredit ? "badge badge-success" : "badge badge-danger"}>
              {totalDebit === totalCredit ? "Balanced" : "Out of balance"}
            </span>
            <span className="mono">Σ DR {formatInr(String(totalDebit))} {totalDebit === totalCredit ? "=" : "≠"} Σ CR {formatInr(String(totalCredit))}</span>
          </>
        )}
      </div>
    </div>
  );
}

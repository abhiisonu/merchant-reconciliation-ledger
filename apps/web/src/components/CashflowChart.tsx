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
      debit: net > 0n ? net : 0n,
      credit: net < 0n ? -net : 0n,
    };
  });

  let totalDebit = 0n;
  let totalCredit = 0n;
  let maxAbs = 0n;
  for (const row of parsed) {
    totalDebit += row.debit;
    totalCredit += row.credit;
    const amount = row.debit + row.credit;
    if (amount > maxAbs) maxAbs = amount;
  }
  const hovered = parsed.find((r) => r.code === hoveredCode) ?? null;

  const pctOf = (part: bigint, whole: bigint): string => {
    if (whole <= 0n || part <= 0n) return "0.0%";
    const tenths = Number((part * 1000n) / whole);
    return `${(tenths / 10).toFixed(1)}%`;
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div className="balance-chart" role="group" aria-label="Net balances by account">
        <div className="balance-heading">
          <span>Account</span>
          <div className="balance-bars">
            <span style={{ textAlign: "right" }}>← Debits</span>
            <span>Credits →</span>
          </div>
          <span style={{ textAlign: "right" }}>Net Position</span>
        </div>

        {parsed.map((r) => {
          const abs = r.debit + r.credit;
          const side = r.debit ? "DR" : r.credit ? "CR" : "";
          const widthPct = abs > 0n ? Math.max(3, Number((abs * 100n) / maxAbs)) : 0;
          const active = hoveredCode === r.code;
          return (
            <div
              key={r.code}
              role="group"
              tabIndex={0}
              aria-label={`${r.code} ${r.account}: ${formatInr(String(abs))} ${side}`}
              title={r.account}
              onFocus={() => setHoveredCode(r.code)}
              onBlur={() => setHoveredCode(null)}
              onMouseEnter={() => setHoveredCode(r.code)}
              onMouseLeave={() => setHoveredCode(null)}
              className={active ? "balance-row active" : "balance-row"}
            >
              <div style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 13.5 }}>
                <span className="mono" style={{ color: "var(--text-subtle)", marginRight: 6 }}>{r.code}</span>
                <span style={{ fontWeight: 500 }}>{r.account}</span>
              </div>

              <div className="balance-bars">
                <div>{r.debit > 0n && <span style={{ width: widthPct + "%" }} />}</div>
                <div>{r.credit > 0n && <span style={{ width: widthPct + "%" }} />}</div>
              </div>

              <div style={{ textAlign: "right", fontSize: 14 }} className="mono">
                {formatInr(String(abs))}{" "}
                <span style={{ color: "var(--text-muted)", fontSize: 12.5 }}>
                  {side}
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
            <span className="mono">Debits {formatInr(String(totalDebit))} {totalDebit === totalCredit ? "=" : "≠"} Credits {formatInr(String(totalCredit))}</span>
          </>
        )}
      </div>
    </div>
  );
}

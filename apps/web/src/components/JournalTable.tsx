import { formatInr } from "../lib/api.js";
import type { journalTotals } from "../lib/statement.js";

type Props = {
  legs: readonly (readonly [string, string])[];
  totals?: ReturnType<typeof journalTotals>;
};

export function JournalTable({ legs, totals }: Props) {
  return (
    <table className="journal-table">
      <thead>
        <tr><th>Account</th><th>Debit</th><th>Credit</th></tr>
      </thead>
      <tbody>
        {legs.map(([account, amount], index) => {
          const paise = BigInt(amount);
          return (
            <tr key={index}>
              <td>{account}</td>
              <td className="mono">{paise > 0n ? formatInr(amount) : "—"}</td>
              <td className="mono">{paise < 0n ? formatInr(String(-paise)) : "—"}</td>
            </tr>
          );
        })}
      </tbody>
      {totals && (
        <tfoot>
          <tr>
            <th scope="row">Total</th>
            <td>{formatInr(String(totals.debit))}</td>
            <td>{formatInr(String(totals.credit))}</td>
          </tr>
        </tfoot>
      )}
    </table>
  );
}

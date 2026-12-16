// Generates a large synthetic Indian merchant CSV dataset for scale/virtualization testing
// Usage: node scripts/seed-scale.mjs [rows=2000] [outFile=fixtures/scale-2000.csv]
import { writeFile } from "node:fs/promises";

const count = Math.max(4, Number(process.argv[2] ?? "2000"));
const outFile = process.argv[3] ?? `fixtures/scale-${count}.csv`;

const lines = ["kind,id,reference,date,amount_paise,fee_paise"];
const groups = Math.floor(count / 4);

for (let i = 1; i <= groups; i++) {
  const amt = 10000 + (i % 500) * 100;
  const fee = Math.floor(amt * 0.02);
  const net = amt - fee;
  const day = String(((i - 1) % 28) + 1).padStart(2, "0");
  lines.push(`invoice,SC-INV-${i},SC-ORD-${i},2026-12-${day},${amt},0`);
  lines.push(`payment,SC-PAY-${i},SC-ORD-${i},2026-12-${day},${amt},0`);
  lines.push(`payout,SC-SET-${i},SC-PAY-${i},2026-12-${day},${amt},${fee}`);
  lines.push(`bank,SC-BNK-${i},SC-SET-${i},2026-12-${day},${net},0`);
}

await writeFile(outFile, lines.join("\n"), "utf8");
console.log(`Generated ${lines.length - 1} synthetic rows at ${outFile}`);

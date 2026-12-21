import { parseCsvDocument, runDeterministicReconciliation, validateBalancedJournal } from "./engine/index.js";
const input = document.querySelector("#evidence");
const sample = await fetch("./sample.csv").then(response => response.text());
let decisions = new Map();
let journals = new Map();
let source = "";
const cell = (row, value) => { const td = row.insertCell(); td.textContent = value; return td; };
function render() {
  try {
    if (source !== input.value) { source = input.value; decisions.clear(); journals.clear(); }
    const parsed = parseCsvDocument(source);
    if (parsed.errors.length) throw new Error(parsed.errors.map(e => `Row ${e.row}: ${e.message}`).join("; "));
    const rows = parsed.validRows.map(row => ({...row, id: row.kind + "/" + row.externalId}));
    const result = runDeterministicReconciliation(rows, decisions);
    document.querySelector("#status").textContent = `${rows.length} evidence rows · ${result.proposals.length} pending proposals`;
    const table = document.querySelector("#proposals"); table.replaceChildren();
    for (const proposal of result.proposals) {
      const row = table.insertRow();
      cell(row, proposal.title + " — " + proposal.explanation);
      cell(row, proposal.legs.map(([account, amount]) => account + ": " + amount).join(" | "));
      const button = document.createElement("button"); button.textContent = "Approve";
      button.onclick = () => {
        validateBalancedJournal(proposal.legs.map(([account, amount]) => ({account, amount: BigInt(amount)})));
        decisions.set(proposal.key, "approved"); journals.set(proposal.key, proposal.legs); render();
      };
      row.insertCell().append(button);
    }
    const list = document.querySelector("#exceptions"); list.replaceChildren();
    for (const exception of result.exceptions) {
      const li = document.createElement("li"); li.textContent = exception.record + ": " + exception.reason; list.append(li);
    }
    const balances = new Map();
    for (const legs of journals.values()) for (const [account, amount] of legs) balances.set(account, (balances.get(account) ?? 0n) + BigInt(amount));
    const body = document.querySelector("#balances"); body.replaceChildren();
    for (const [account, amount] of balances) { const row = body.insertRow(); cell(row, account); cell(row, amount.toString()); }
    const net = [...balances.values()].reduce((sum, amount) => sum + amount, 0n);
    document.querySelector("#balance-status").textContent = `${journals.size} simulated journal(s) · net ${net} paise`;
  } catch (error) {
    document.querySelector("#status").textContent = error.message;
    for (const id of ["proposals", "exceptions", "balances"]) document.querySelector("#"+id).replaceChildren();
    document.querySelector("#balance-status").textContent = "";
  }
}
input.addEventListener("input", () => {
  for (const id of ["proposals", "exceptions", "balances"]) document.querySelector("#"+id).replaceChildren();
  document.querySelector("#status").textContent = "Evidence changed. Run reconciliation to review the new records.";
  document.querySelector("#balance-status").textContent = "";
  source = "";
  decisions.clear();
  journals.clear();
});
document.querySelector("#run").onclick = render;
document.querySelector("#reset").onclick = () => { input.value = sample; source = ""; render(); };
input.value = sample; render();

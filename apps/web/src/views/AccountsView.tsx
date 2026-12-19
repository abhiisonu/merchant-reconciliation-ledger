import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { invalidateKeys } from "../lib/queryKeys";
import { Plus } from "lucide-react";
import { useState } from "react";
import { Modal } from "../components/Modal.js";
import { VirtualTable } from "../components/VirtualTable.js";
import { apiFetch, formatInr, makeIdempotencyKey } from "../lib/api.js";

interface Account {
  id: string;
  code: string;
  name: string;
  accountType: string;
  normalBalance: string;
  isSystem: boolean;
  balancePaise: string;
}

export default function AccountsView({
  onNotify,
  readOnly,
}: {
  onNotify: (msg: string, isError?: boolean) => void;
  readOnly: boolean;
}) {
  const qc = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({
    code: "",
    name: "",
    accountType: "expense",
    normalBalance: "debit",
  });

  const { data = [], isLoading, isError, refetch } = useQuery({
    queryKey: ["accounts"],
    queryFn: ({ signal }) => apiFetch<Account[]>("accounts", { signal }),
  });

  const createMut = useMutation({
    mutationFn: () =>
      apiFetch("accounts", {
        body: form,
        idempotencyKey: makeIdempotencyKey("acc", form.code, form.name),
      }),
    onSuccess: () => {
      void invalidateKeys(qc, ["accounts", "dashboard"]);
      setShowCreate(false);
      setForm({ code: "", name: "", accountType: "expense", normalBalance: "debit" });
      onNotify("Account added to Chart of Accounts");
    },
    onError: (e: Error) => onNotify(e.message, true),
  });

  return (
    <>
      <div className="page-header">
        <div>
          <h2 className="page-title">Chart of accounts</h2>
          <span className="page-sub">
            Review account types, normal balances and current positions.
          </span>
        </div>
        {!readOnly && (
          <button className="btn btn-primary" onClick={() => setShowCreate(true)}>
            <Plus size={14} /> New Account
          </button>
        )}
      </div>

      <VirtualTable
        data={data}
        loading={isLoading}
        errorMessage={isError ? "Could not load accounts." : undefined}
        onRetry={() => void refetch()}
        getRowKey={(r) => r.id}
        columns={[
          { key: "code", header: "Code", width: "100px", sortValue: (r) => r.code, render: (r) => <span className="mono">{r.code}</span> },
          { key: "name", header: "Account Name", width: "minmax(180px, 1fr)", sortValue: (r) => r.name, render: (r) => r.name },
          { key: "type", header: "Type", width: "110px", sortValue: (r) => r.accountType, render: (r) => <span className="badge badge-neutral">{r.accountType}</span> },
          { key: "norm", header: "Normal", width: "90px", render: (r) => r.normalBalance },
          { key: "sys", header: "Scope", width: "90px", render: (r) => (r.isSystem ? "System" : "Custom") },
          { key: "bal", header: "Net Balance", width: "150px", align: "right", sortValue: (r) => BigInt(r.balancePaise), render: (r) => <span className="mono">{formatInr(r.balancePaise)}</span> },
        ]}
      />

      <Modal
        open={showCreate}
        onClose={() => setShowCreate(false)}
        label="Create ledger account"
        width="min(440px, 92vw)"
      >
        <h3 style={{ marginTop: 0 }}>Create Ledger Account</h3>
        <div className="form-grid" style={{ marginBottom: 14 }}>
          <label className="field">
            Code
            <input className="input" placeholder="e.g. 5200" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} />
          </label>
          <label className="field">
            Name
            <input className="input" placeholder="e.g. Refund expense" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </label>
          <label className="field">
            Account Type
            <select className="select" value={form.accountType} onChange={(e) => setForm({ ...form, accountType: e.target.value })}>
              <option value="asset">Asset</option>
              <option value="liability">Liability</option>
              <option value="equity">Equity</option>
              <option value="revenue">Revenue</option>
              <option value="expense">Expense</option>
            </select>
          </label>
          <label className="field">
            Normal Balance
            <select className="select" value={form.normalBalance} onChange={(e) => setForm({ ...form, normalBalance: e.target.value })}>
              <option value="debit">Debit</option>
              <option value="credit">Credit</option>
            </select>
          </label>
        </div>
        <div className="row-gap">
          <button
            className="btn btn-primary"
            disabled={createMut.isPending || !form.code.trim() || !form.name.trim()}
            onClick={() => createMut.mutate()}
          >
            Create Account
          </button>
          <button className="btn" disabled={createMut.isPending} onClick={() => setShowCreate(false)}>Cancel</button>
        </div>
      </Modal>
    </>
  );
}

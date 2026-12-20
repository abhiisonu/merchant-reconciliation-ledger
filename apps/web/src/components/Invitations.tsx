import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "../lib/api.js";
import { Modal } from "./Modal.js";

type Role = "analyst" | "auditor";
interface InviteRow {
  id: string;
  role: Role;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  redeemedBy: string | null;
  redeemedAt: string | null;
}

export function InvitePanel() {
  const qc = useQueryClient();
  const [role, setRole] = useState<Role>("analyst");
  const [copied, setCopied] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const list = useQuery({
    queryKey: ["invitations"],
    queryFn: ({ signal }) => apiFetch<InviteRow[]>("invitations", { signal }),
  });
  const invite = useMutation({
    mutationFn: () =>
      apiFetch<{ token: string; role: Role; expiresAt: string }>(
        "invitations",
        { body: { role } },
      ),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["invitations"] }),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => apiFetch(`invitations/${id}/revoke`, { method: "POST" }),
    onSuccess: async (_, id) => {
      const issued = invite.data;
      if (issued) {
        // The list identifies invitations by the first 12 hex characters of the token hash.
        const hash = await crypto.subtle?.digest("SHA-256", new TextEncoder().encode(issued.token));
        const issuedId = hash && Array.from(new Uint8Array(hash, 0, 6),
          byte => byte.toString(16).padStart(2, "0")).join("");
        if (!issuedId || issuedId === id) {
          invite.reset();
          setCopied(false);
        }
      }
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["invitations"] }),
  });
  return (
    <section className="card" aria-label="Team invitations">
      <h3>
        <strong>Team invitations</strong>
      </h3>
      <p>Share a one-time invitation privately. It expires in 24 hours.</p>
      <form
        className="row-gap"
        style={{ margin: "10px 0" }}
        onSubmit={(e) => {
          e.preventDefault();
          setCopied(false);
          invite.mutate();
        }}
      >
        <label className="field">
          Workspace role
          <select
            className="input"
            value={role}
            onChange={(e) => setRole(e.target.value as Role)}
          >
            <option value="analyst">Analyst</option>
            <option value="auditor">Auditor</option>
          </select>
        </label>
        <button className="btn btn-primary" disabled={invite.isPending || revoke.isPending}>
          {invite.isPending ? "Creating…" : "Create invitation"}
        </button>
      </form>
      {invite.data && (
        <>
          <label className="field">
            {invite.data.role === "analyst"
              ? "Analyst invitation code"
              : "Auditor invitation code"}
            <input
              className="input mono"
              readOnly
              onFocus={(e) => e.currentTarget.select()}
              value={invite.data.token}
            />
          </label>
          <div className="row-gap" style={{ marginTop: 8 }}>
            <button
              className="btn btn-sm"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(invite.data.token);
                  setCopied(true);
                } catch {
                  setCopied(false);
                }
              }}
            >
              Copy code
            </button>
            <span role="status">
              {copied ? "Copied. " : ""}Expires{" "}
              {new Date(invite.data.expiresAt).toLocaleString()}.
            </span>
          </div>
        </>
      )}
      {invite.isError && <p role="alert">{invite.error.message}</p>}
      {revoke.isError && <p role="alert">{revoke.error.message}</p>}
      {revoke.isSuccess && <p role="status">Invitation revoked.</p>}
      {list.isLoading && <p style={{ fontSize: 13, color: "var(--text-subtle)", marginTop: 10 }}>Loading workspace invitations…</p>}
      {list.isError && <p role="alert">{list.error.message}</p>}
      {!!list.data?.length && (
        <div style={{ marginTop: 12 }}>
          {(showAll ? list.data : list.data.slice(0, 8)).map((inv) => (
            <div key={inv.id} className="hairline-row">
              <div>
                <span className="mono">{inv.id}</span> · <strong>{inv.role}</strong>{" "}
                <span style={{ fontSize: 12.5, color: "var(--text-subtle)" }}>
                  {inv.redeemedBy
                    ? `Redeemed by ${inv.redeemedBy}`
                    : `Expires ${new Date(inv.expiresAt).toLocaleString()}`}
                </span>
              </div>
              {!inv.redeemedAt && (
                <button
                  className="btn btn-sm"
                  disabled={revoke.isPending || invite.isPending}
                  onClick={() => revoke.mutate(inv.id)}
                >
                  Revoke
                </button>
              )}
            </div>
          ))}
          {list.data.length > 8 && (
            <div style={{ marginTop: 8 }}>
              <button type="button" className="btn btn-sm" onClick={() => setShowAll((s) => !s)}>
                {showAll ? "Show recent 8" : `Show all (${list.data.length})`}
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

export function JoinWorkspace({
  close,
  done,
}: {
  close: () => void;
  done: (login: string) => void;
}) {
  const [token, setToken] = useState("");
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const join = useMutation({
    mutationFn: () =>
      apiFetch<{ login: string }>("invitations/redeem", {
        body: { token: token.trim(), login: login.trim(), password },
      }),
    onSuccess: (data) => done(data.login),
  });
  return (
    <Modal open label="Join a workspace" onClose={() => { if (!join.isPending) close(); }}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          join.mutate();
        }}
        className="document-review"
      >
        <h3>
          <strong>Join a workspace</strong>
        </h3>
        <p>
          Enter the invitation code from your workspace administrator. Choose
          your own username and password.
        </p>
        <label className="field">
          Invitation code
          <input
            className="input mono"
            autoComplete="off"
            required
            maxLength={160}
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        </label>
        <label className="field">
          New username
          <input
            className="input"
            autoComplete="username"
            required
            maxLength={50}
            pattern="[A-Za-z0-9_\\-]+"
            value={login}
            onChange={(e) => setLogin(e.target.value)}
          />
        </label>
        <label className="field">
          New password
          <input
            className="input"
            type="password"
            autoComplete="new-password"
            required
            minLength={12}
            maxLength={200}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        <p>Use at least 12 characters.</p>
        {join.isError && <p role="alert">{join.error.message}</p>}
        <div className="row-gap">
          <button className="btn btn-primary" disabled={join.isPending}>
            {join.isPending ? "Joining…" : "Join workspace"}
          </button>
          <button
            className="btn"
            type="button"
            disabled={join.isPending}
            onClick={close}
          >
            Cancel
          </button>
        </div>
      </form>
    </Modal>
  );
}

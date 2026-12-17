import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { apiFetch } from "../lib/api.js";
import { Modal } from "./Modal.js";

type Role = "analyst" | "auditor";

export function InvitePanel() {
  const [role, setRole] = useState<Role>("analyst");
  const [copied, setCopied] = useState(false);
  const invite = useMutation({
    mutationFn: () =>
      apiFetch<{ token: string; role: Role; expiresAt: string }>(
        "invitations",
        { body: { role } },
      ),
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
        <button className="btn btn-primary" disabled={invite.isPending}>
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
    <Modal open label="Join a workspace" onClose={close}>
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

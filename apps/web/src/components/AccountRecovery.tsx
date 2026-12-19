import { useState } from "react";
import { apiFetch } from "../lib/api.js";
import { Modal } from "./Modal.js";

export function RecoveryPanel() {
  const [login, setLogin] = useState("");
  const [issued, setIssued] = useState<{
    login: string;
    token: string;
    expiresAt: string;
  }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  return (
    <section className="card" aria-label="Member account recovery">
      <h3>Member account recovery</h3>
      <p>
        Issue a code for an analyst or auditor in this workspace. Share it
        privately. A new code replaces the previous one and expires in 30
        minutes.
      </p>
      <form
        className="row-gap"
        style={{ flexWrap: "wrap", margin: "10px 0" }}
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          setIssued(undefined);
          setError("");
          try {
            setIssued(
              await apiFetch("account-recovery", {
                body: { login: login.trim() },
              }),
            );
          } catch (err) {
            setError((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <label className="field">
          Member username
          <input
            className="input"
            required
            maxLength={50}
            value={login}
            onChange={(event) => setLogin(event.target.value)}
          />
        </label>
        <button className="btn btn-primary" disabled={busy}>
          {busy ? "Issuing…" : "Issue recovery code"}
        </button>
      </form>
      {issued && (
        <>
          <label className="field">
            Recovery code for {issued.login}
            <input
              className="input mono"
              readOnly
              value={issued.token}
              onFocus={(event) => event.currentTarget.select()}
            />
          </label>
          <p role="status">
            Expires {new Date(issued.expiresAt).toLocaleString()}.
          </p>
          <button className="btn btn-sm" onClick={() => setIssued(undefined)}>
            Hide code
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

export function ResetPassword({
  close,
  done,
  initialLogin,
}: {
  close: () => void;
  done: (login: string) => void;
  initialLogin: string;
}) {
  const [login, setLogin] = useState(initialLogin);
  const [token, setToken] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  return (
    <Modal open label="Reset password" onClose={() => { if (!busy) close(); }}>
      <form
        className="document-review"
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          setError("");
          try {
            const result = await apiFetch<{ login: string }>(
              "account-recovery/redeem",
              {
                body: { login: login.trim(), token: token.trim(), password },
              },
            );
            done(result.login);
          } catch (err) {
            setError((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <h3>Reset password</h3>
        <p>
          Ask your workspace administrator for a one-time code. If you are an
          administrator, contact the deployment owner. Resetting closes all
          sessions for your account.
        </p>
        <label className="field">
          Username
          <input
            className="input"
            autoComplete="username"
            required
            maxLength={50}
            value={login}
            onChange={(event) => setLogin(event.target.value)}
          />
        </label>
        <label className="field">
          Recovery code
          <input
            className="input mono"
            autoComplete="off"
            required
            maxLength={160}
            value={token}
            onChange={(event) => setToken(event.target.value)}
          />
        </label>
        <label className="field">
          New password (12 or more characters)
          <input
            className="input"
            type="password"
            autoComplete="new-password"
            required
            minLength={12}
            maxLength={200}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
        {error && <p role="alert">{error}</p>}
        <div className="row-gap">
          <button className="btn btn-primary" disabled={busy}>
            {busy ? "Resetting…" : "Reset password"}
          </button>
          <button className="btn" type="button" onClick={close} disabled={busy}>
            Cancel
          </button>
        </div>
      </form>
    </Modal>
  );
}

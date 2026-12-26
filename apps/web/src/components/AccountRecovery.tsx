import { useMutation } from "@tanstack/react-query";
import { TextField } from "./Fields.js";
import { useState } from "react";
import { apiFetch } from "../lib/api.js";

export function RecoveryPanel() {
  const [login, setLogin] = useState("");
  const issue = useMutation({
    gcTime: 0,
    mutationFn: () => apiFetch<{ login: string; token: string; expiresAt: string }>(
      "account-recovery", { body: { login: login.trim() } },
    ),
  });
  const issued = issue.data;
  const busy = issue.isPending;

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
        onSubmit={event => {
          event.preventDefault();
          if (!busy) issue.mutate();
        }}
      >
        <TextField
          label="Member username"
          labelClassName="field"
          required
          maxLength={50}
          value={login}
          onValueChange={setLogin}
        />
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
          <button className="btn btn-sm" onClick={() => issue.reset()}>
            Hide code
          </button>
        </>
      )}
      {issue.isError && <p role="alert">{issue.error.message}</p>}
    </section>
  );
}

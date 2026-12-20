import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, ShieldAlert, UserCheck } from "lucide-react";
import { useState } from "react";
import { apiFetch } from "../lib/api.js";
import { invalidateKeys } from "../lib/queryKeys.js";

interface IdentityStatus {
  mfaEnabled: boolean;
  mfaEnabledAt: string | null;
  recoveryCodesRemaining: number;
  workspaceMembers: { login: string; role: string }[];
}

export function IdentityLifecyclePanel({
  user,
  onSignedOut,
}: {
  user: { login: string; role: string };
  onSignedOut?: () => void;
}) {
  const qc = useQueryClient();
  const status = useQuery({
    queryKey: ["identity-status"],
    queryFn: ({ signal }) => apiFetch<IdentityStatus>("identity/status", { signal }),
  });

  const [setupData, setSetupData] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [mfaCode, setMfaCode] = useState("");
  const [mfaPassword, setMfaPassword] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [mfaMessage, setMfaMessage] = useState("");

  const [targetOwner, setTargetOwner] = useState("");
  const [ownerPassword, setOwnerPassword] = useState("");
  const [ownerMessage, setOwnerMessage] = useState("");

  const [closePassword, setClosePassword] = useState("");
  const [closeConfirm, setCloseConfirm] = useState("");
  const [closeMessage, setCloseMessage] = useState("");

  const [curPw, setCurPw] = useState("");
  const [nextPw, setNextPw] = useState("");
  const [pwMessage, setPwMessage] = useState("");
  const [showAllEvents, setShowAllEvents] = useState(false);

  const securityEvents = useQuery({
    queryKey: ["security-events"],
    queryFn: ({ signal }) =>
      apiFetch<{ id: string; action: string; target: string; actor: string; createdAt: string }[]>(
        "identity/security-events",
        { signal },
      ),
  });

  const changePassword = useMutation({
    mutationFn: () =>
      apiFetch("identity/password/change", {
        body: { currentPassword: curPw, newPassword: nextPw },
      }),
    onSuccess: () => {
      setCurPw("");
      setNextPw("");
      setPwMessage("Password updated and other active sessions revoked.");
      void qc.invalidateQueries({ queryKey: ["sessions"] });
      void qc.invalidateQueries({ queryKey: ["security-events"] });
    },
    onError: (e: Error) => setPwMessage(e.message),
  });

  const setupMfa = useMutation({
    mutationFn: () => apiFetch<{ secret: string; otpauthUri: string }>("identity/mfa/setup", { method: "POST" }),
    onSuccess: (d) => {
      setSetupData(d);
      setRecoveryCodes(null);
      setMfaMessage("");
    },
    onError: (e: Error) => setMfaMessage(e.message),
  });

  const enableMfa = useMutation({
    mutationFn: () =>
      apiFetch<{ enabled: boolean; recoveryCodes: string[] }>("identity/mfa/enable", {
        body: { password: mfaPassword, secret: setupData?.secret, code: mfaCode },
      }),
    onSuccess: (d) => {
      setRecoveryCodes(d.recoveryCodes);
      setSetupData(null);
      setMfaPassword("");
      setMfaCode("");
      setMfaMessage("Two-factor authentication enabled.");
      void invalidateKeys(qc, ["identity-status", "sessions", "security-events"]);
    },
    onError: (e: Error) => setMfaMessage(e.message),
  });

  const disableMfa = useMutation({
    mutationFn: () =>
      apiFetch("identity/mfa/disable", {
        body: { password: mfaPassword, code: mfaCode },
      }),
    onSuccess: () => {
      setMfaPassword("");
      setMfaCode("");
      setRecoveryCodes(null);
      setMfaMessage("Two-factor authentication disabled.");
      void invalidateKeys(qc, ["identity-status", "sessions", "security-events"]);
    },
    onError: (e: Error) => setMfaMessage(e.message),
  });

  const transferOwner = useMutation({
    mutationFn: () =>
      apiFetch<{ transferredTo: string }>("identity/ownership/transfer", {
        body: { targetLogin: targetOwner, password: ownerPassword },
      }),
    onSuccess: (d) => {
      setOwnerPassword("");
      setOwnerMessage(`Workspace ownership transferred to ${d.transferredTo}. Reloading session…`);
      if (typeof BroadcastChannel !== "undefined") {
        const channel = new BroadcastChannel("rupeetrace-session");
        channel.postMessage("changed");
        channel.close();
      }
      window.location.reload();
    },
    onError: (e: Error) => setOwnerMessage(e.message),
  });

  const closeAccount = useMutation({
    mutationFn: () =>
      apiFetch("identity/account/close", {
        body: { password: closePassword, confirmation: closeConfirm },
      }),
    onSuccess: () => {
      qc.clear();
      onSignedOut?.();
    },
    onError: (e: Error) => setCloseMessage(e.message),
  });

  const readOnly = user.role === "auditor";
  const otherMembers = (status.data?.workspaceMembers ?? []).filter((m) => m.login !== user.login);

  return (
    <>
      <section className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }} aria-label="Two-factor authentication">
        <div className="row-between">
          <div>
            <h3 style={{ margin: 0, fontSize: 16 }}>
              <KeyRound size={15} style={{ verticalAlign: "text-bottom", marginRight: 6 }} />
              Two-factor authentication
            </h3>
            <span style={{ fontSize: 13, color: "var(--text-muted)" }}>
              Use an authenticator app and keep backup codes for account recovery.
            </span>
          </div>
          <span className={`badge ${status.isError ? "badge-danger" : status.data?.mfaEnabled ? "badge-success" : "badge-neutral"}`}>
            {status.isError
              ? "Unavailable"
              : status.isLoading
                ? "Checking…"
                : status.data?.mfaEnabled
                  ? `Enabled (${status.data.recoveryCodesRemaining} recovery left)`
                  : "Disabled"}
          </span>
        </div>

        {!status.isLoading && !status.isError && !status.data?.mfaEnabled && !setupData && (
          <div>
            <button className="btn" disabled={setupMfa.isPending} onClick={() => setupMfa.mutate()}>
              Set up authenticator
            </button>
          </div>
        )}

        {setupData && (
          <div style={{ display: "flex", flexDirection: "column", gap: 10, padding: 12, borderRadius: 8, background: "var(--bg-subtle)" }}>
            <div style={{ fontSize: 13 }}>
              Add this secret key to your authenticator app: <code className="mono" style={{ overflowWrap: "anywhere" }}>{setupData.secret}</code>
            </div>
            <div className="form-grid">
              <label className="field">
                Current password
                <input
                  className="input"
                  type="password"
                  value={mfaPassword}
                  onChange={(e) => setMfaPassword(e.target.value)}
                />
              </label>
              <label className="field">
                6-digit code
                <input
                  className="input mono"
                  inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="000000"
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value)}
                />
              </label>
            </div>
            <div className="row-gap">
              <button
                className="btn btn-sm"
                disabled={!mfaPassword || !mfaCode.trim() || enableMfa.isPending}
                onClick={() => enableMfa.mutate()}
              >
                Verify &amp; Enable MFA
              </button>
              <button className="btn btn-sm" disabled={enableMfa.isPending} onClick={() => {
                setSetupData(null);
                setMfaPassword("");
                setMfaCode("");
                setMfaMessage("");
              }}>
                Cancel
              </button>
            </div>
          </div>
        )}

        {recoveryCodes && (
          <div style={{ padding: 12, borderRadius: 8, border: "1px solid var(--border-strong)" }}>
            <strong style={{ fontSize: 13.5 }}>Save these single-use recovery codes</strong>
            <div className="mono" style={{ marginTop: 8, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 155px), 1fr))", gap: 6 }}>
              {recoveryCodes.map((c) => (
                <span key={c}>{c}</span>
              ))}
            </div>
            <div className="row-gap" style={{ marginTop: 10 }}>
              <button
                className="btn btn-sm"
                onClick={() => {
                  void navigator.clipboard?.writeText(recoveryCodes.join("\n"));
                }}
              >
                Copy codes
              </button>
              <button
                className="btn btn-sm"
                onClick={() => {
                  if (window.confirm("Hide these recovery codes? They cannot be shown again.")) {
                    setRecoveryCodes(null);
                  }
                }}
              >
                Hide recovery codes
              </button>
            </div>
          </div>
        )}

        {status.data?.mfaEnabled && (
          <div className="form-grid" style={{ alignItems: "end" }}>
            <label className="field">
              Password
              <input className="input" type="password" value={mfaPassword} onChange={(e) => setMfaPassword(e.target.value)} />
            </label>
            <label className="field">
              TOTP or recovery code
              <input className="input mono" value={mfaCode} onChange={(e) => setMfaCode(e.target.value)} />
            </label>
            <button className="btn" disabled={disableMfa.isPending} onClick={() => disableMfa.mutate()}>
              Disable MFA
            </button>
          </div>
        )}

        {mfaMessage && <div role={enableMfa.isError || disableMfa.isError ? "alert" : "status"} style={{ fontSize: 13, color: "var(--text-muted)" }}>{mfaMessage}</div>}
      </section>

      {user.role === "admin" && (
        <section className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }} aria-label="Ownership transfer">
          <div>
            <h3 style={{ margin: 0, fontSize: 16 }}>
              <UserCheck size={15} style={{ verticalAlign: "text-bottom", marginRight: 6 }} />
              Workspace Ownership Transfer
            </h3>
            <span style={{ fontSize: 13, color: "var(--text-muted)" }}>
              Promote an active workspace member to Administrator and step down to Analyst
            </span>
          </div>
          {otherMembers.length === 0 ? (
            <span style={{ fontSize: 13, color: "var(--text-subtle)" }}>
              Invite another member before transferring ownership.
            </span>
          ) : (
            <div className="form-grid" style={{ alignItems: "end" }}>
              <label className="field">
                New owner
                <select className="select" value={targetOwner} onChange={(e) => setTargetOwner(e.target.value)}>
                  <option value="">Select member…</option>
                  {otherMembers.map((m) => (
                    <option key={m.login} value={m.login}>
                      {m.login} ({m.role})
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                Confirm password
                <input
                  className="input"
                  type="password"
                  value={ownerPassword}
                  onChange={(e) => setOwnerPassword(e.target.value)}
                />
              </label>
              <button
                className="btn"
                disabled={!targetOwner || !ownerPassword || transferOwner.isPending}
                onClick={() => {
                  if (
                    window.confirm(
                      `Transfer workspace ownership to ${targetOwner}? You will step down from Administrator to Analyst immediately.`,
                    )
                  ) {
                    transferOwner.mutate();
                  }
                }}
              >
                Transfer Ownership
              </button>
            </div>
          )}
          {ownerMessage && <div role={transferOwner.isError ? "alert" : "status"} style={{ fontSize: 13, color: "var(--text-muted)" }}>{ownerMessage}</div>}
        </section>
      )}

      <section className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }} aria-label="Change password">
          <div>
            <h3 style={{ margin: 0, fontSize: 16 }}>Change password</h3>
            <span style={{ fontSize: 13, color: "var(--text-muted)" }}>
              Use a new password (12–200 characters) and revoke all other active sessions
            </span>
          </div>
          <div className="form-grid" style={{ alignItems: "end" }}>
            <label className="field">
              Current password
              <input className="input" type="password" autoComplete="current-password" value={curPw} onChange={(e) => setCurPw(e.target.value)} />
            </label>
            <label className="field">
              New password
              <input className="input" type="password" autoComplete="new-password" maxLength={200} value={nextPw} onChange={(e) => setNextPw(e.target.value)} />
            </label>
            <button
              className="btn"
              disabled={!curPw || nextPw.length < 12 || changePassword.isPending}
              onClick={() => changePassword.mutate()}
            >
              Update password
            </button>
          </div>
          {pwMessage && <div role={changePassword.isError ? "alert" : "status"} style={{ fontSize: 13, color: "var(--text-muted)" }}>{pwMessage}</div>}
      </section>

      <section className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }} aria-label="Security event history">
        <div className="row-between">
          <h3 style={{ margin: 0, fontSize: 16 }}>Security event history</h3>
          <span className="mono" style={{ fontSize: 12, color: "var(--text-subtle)" }}>
            Tenant-scoped audit trail
          </span>
        </div>
        {securityEvents.isError ? (
          <div className="row-between" role="alert" style={{ fontSize: 13 }}>
            <span style={{ color: "var(--danger)" }}>Could not load security events.</span>
            <button className="btn btn-sm" onClick={() => void securityEvents.refetch()}>Retry</button>
          </div>
        ) : securityEvents.isLoading ? (
          <span style={{ fontSize: 13, color: "var(--text-subtle)" }}>Loading identity events…</span>
        ) : !securityEvents.data?.length ? (
          <span style={{ fontSize: 13, color: "var(--text-subtle)" }}>No identity events recorded yet.</span>
        ) : (
          <div>
            {(showAllEvents ? securityEvents.data : securityEvents.data.slice(0, 8)).map((ev) => (
              <div key={ev.id} className="hairline-row">
                <div>
                  <span className="mono" style={{ fontWeight: 600 }}>{ev.action}</span>{" "}
                  <span style={{ color: "var(--text-muted)" }}>on {ev.target}</span>
                </div>
                <span className="mono" style={{ fontSize: 12, color: "var(--text-subtle)" }}>
                  {ev.actor} · {new Date(ev.createdAt).toLocaleString()}
                </span>
              </div>
            ))}
            {securityEvents.data.length > 8 && (
              <div style={{ marginTop: 8 }}>
                <button type="button" className="btn btn-sm" onClick={() => setShowAllEvents((s) => !s)}>
                  {showAllEvents ? "Show recent 8" : `Show all (${securityEvents.data.length})`}
                </button>
              </div>
            )}
          </div>
        )}
      </section>

      {!readOnly && (
        <section className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }} aria-label="Close account">
          <div>
            <h3 style={{ margin: 0, fontSize: 16 }}>
              <ShieldAlert size={15} style={{ verticalAlign: "text-bottom", marginRight: 6 }} />
              Account Closure
            </h3>
            <span style={{ fontSize: 13, color: "var(--text-muted)" }}>
              Deactivate login access and revoke all sessions while retaining immutable financial audit records
            </span>
          </div>
          <div className="form-grid" style={{ alignItems: "end" }}>
            <label className="field">
              Password
              <input className="input" type="password" value={closePassword} onChange={(e) => setClosePassword(e.target.value)} />
            </label>
            <label className="field">
              Type CLOSE to confirm
              <input className="input mono" placeholder="CLOSE" value={closeConfirm} onChange={(e) => setCloseConfirm(e.target.value)} />
            </label>
            <button
              className="btn btn-danger"
              disabled={closeConfirm !== "CLOSE" || !closePassword || closeAccount.isPending}
              onClick={() => closeAccount.mutate()}
            >
              Close Account
            </button>
          </div>
          {closeMessage && <div role="alert" style={{ fontSize: 13, color: "var(--danger)" }}>{closeMessage}</div>}
        </section>
      )}
    </>
  );
}

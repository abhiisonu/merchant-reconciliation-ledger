import { TextField } from "./Fields.js";
import { ArrowRight, Eye, EyeOff } from "lucide-react";
import { useState } from "react";
import { ApiError, apiFetch } from "../lib/api.js";
import { ResetPassword } from "./AccountRecovery.js";
import { BrandMark } from "./BrandMark.js";
import { JoinWorkspace } from "./Invitations.js";

export interface SessionUser {
  login: string;
  tenant: string;
  role: "admin" | "analyst" | "auditor";
}

export function LoginScreen({
  demo,
  publicDemo = false,
  onSignedIn,
  onNotify,
}: {
  demo: boolean;
  publicDemo?: boolean;
  onSignedIn: (user: SessionUser) => void;
  onNotify: (msg: string, isError?: boolean) => void;
}) {
  const [joining, setJoining] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [mfaCode, setMfaCode] = useState("");
  const [mfaNeeded, setMfaNeeded] = useState(false);
  const [authError, setAuthError] = useState("");
  const [authBusy, setAuthBusy] = useState(false);

  const roleHint = {
    admin: "Manage members, close periods and post entries.",
    analyst: "Import records, review matches and post entries.",
    auditor: "Inspect records and verify the ledger in read-only mode.",
  }[login];

  return (
    <main className="login-shell">
      <div className="login-split">
        <div className="login-brief" aria-hidden="true">
          <div className="folio">
            <div className="folio-cover">
              <div className="folio-stamp">
                <BrandMark />
                <span>RupeeTrace</span>
                <hr />
                <small>Merchant ledger</small>
              </div>
            </div>
          </div>
        </div>
        <div className="login-card">
          <div className="brand"><BrandMark/><span className="brand-title">RupeeTrace</span></div>
          <div>
            <h1 className="page-title">{publicDemo ? "Explore the live ledger" : "Sign in to your ledger"}</h1>
            <p>Review your receipts, settlements and bank entries.</p>
          </div>
          {publicDemo ? (
            <div className="row-gap" style={{flexDirection:"column",alignItems:"stretch"}}>
              <p>Explore a private synthetic workspace for one hour. Load the sample merchant records, review matches and inspect the PostgreSQL ledger. Do not upload real financial data.</p>
              {authError && <p role="alert" className="auth-error">{authError}</p>}
              <button className="btn btn-accent" disabled={authBusy} onClick={async () => {
                setAuthBusy(true);setAuthError("");
                try { onSignedIn(await apiFetch<SessionUser>("demo/session",{body:{}})); }
                catch(err){setAuthError((err as Error).message);}
                finally{setAuthBusy(false);}
              }}>{authBusy ? "Opening workspace…" : "Explore live demo"} <ArrowRight size={17}/></button>
            </div>
          ) : <>
          <form
            style={{ display: "flex", flexDirection: "column", gap: 12 }}
            onSubmit={async (e) => {
              e.preventDefault();
              setAuthBusy(true);
              setAuthError("");
              try {
                await apiFetch("login", {
                  body: { login, password, ...(mfaCode.trim() ? { mfaCode: mfaCode.trim() } : {}) },
                });
                const me = await apiFetch<SessionUser>("me");
                setPassword("");
                setMfaCode("");
                setMfaNeeded(false);
                onSignedIn(me);
              } catch (err) {
                const msg = (err as Error).message;
                if ((err instanceof ApiError && err.mfaRequired) || /mfa/i.test(msg)) {
                  setMfaNeeded(true);
                }
                setAuthError(msg);
              } finally {
                setAuthBusy(false);
              }
            }}
          >
            <TextField
              label="Username"
              labelClassName="field"
              required
              autoComplete="username"
              value={login}
              onChange={(e) => {
                setLogin(e.target.value);
                setMfaNeeded(false);
                setMfaCode("");
                setAuthError("");
              }}
            />
            <label className="field">
              Password
              <div style={{ position: "relative" }}>
                <input
                  className="input"
                  style={{ paddingRight: 36 }}
                  type={showPw ? "text" : "password"}
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <button
                  type="button"
                  onClick={() => setShowPw((v) => !v)}
                  aria-label={showPw ? "Hide password" : "Show password"}
                  style={{
                    position: "absolute",
                    right: 6,
                    top: "50%",
                    transform: "translateY(-50%)",
                    border: "none",
                    background: "transparent",
                    color: "var(--text-subtle)",
                    padding: 4,
                    display: "grid",
                    placeItems: "center",
                  }}
                >
                  {showPw ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
            </label>
            {mfaNeeded && (
              <TextField
                label="MFA / Recovery Code"
                labelClassName="field"
                className="input mono"
                autoComplete="one-time-code"
                required
                autoFocus
                placeholder="6-digit TOTP or recovery code"
                value={mfaCode}
                onValueChange={setMfaCode}
              />
            )}
            {authError && <p role="alert" className="auth-error">{authError}</p>}
            <button className="btn btn-accent" disabled={authBusy} aria-busy={authBusy}>
              {authBusy ? "Signing in…" : "Sign in to workspace"} <ArrowRight size={17} />
            </button>
          </form>

          <div className="login-links">
            <button type="button" className="btn" onClick={() => setJoining(true)}>
              Join with invitation
            </button>
            {__WORKSPACE_MODULES__.recovery && <button type="button" className="btn" onClick={() => setResetting(true)}>
              Forgot password?
            </button>}
          </div>

          {resetting && (
            <ResetPassword
              initialLogin={login}
              close={() => setResetting(false)}
              done={(name) => {
                setResetting(false);
                setAuthError("");
                setMfaCode("");
                setMfaNeeded(false);
                setLogin(name);
                setPassword("");
                onNotify("Password reset. Sign in with your new password.");
              }}
            />
          )}
          {joining && (
            <JoinWorkspace
              close={() => setJoining(false)}
              done={(name) => {
                setJoining(false);
                setAuthError("");
                setMfaCode("");
                setMfaNeeded(false);
                setLogin(name);
                setPassword("");
                onNotify("Workspace joined. Sign in with your new password.");
              }}
            />
          )}

          </>}
          {demo && (
            <div className="demo-roles">
              <strong>Demo access</strong>
              <span>Sample records only. Choose a role to fill in the form.</span>
              <div className="segmented-control" role="group" aria-label="Demo profiles">
                {(["admin", "analyst", "auditor"] as const).map((roleName) => (
                  <button
                    key={roleName}
                    aria-pressed={login === roleName}
                    className={`segmented-btn ${login === roleName ? "active" : ""}`}
                    type="button"
                    onClick={() => {
                      setMfaNeeded(false);
                      setMfaCode("");
                      setAuthError("");
                      setLogin(roleName);
                      setPassword("synthetic-demo");
                    }}
                  >
                    {roleName}
                  </button>
                ))}
              </div>
              <span aria-live="polite">{roleHint ?? "Select a role to see what you can access."}</span>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}

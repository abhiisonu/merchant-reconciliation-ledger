import { ArrowRight, Eye, EyeOff } from "lucide-react";
import { useState } from "react";
import { apiFetch } from "../lib/api.js";
import { ResetPassword } from "./AccountRecovery.js";
import { Contours } from "./Contours.js";
import { BrandMark } from "./BrandMark.js";
import { JoinWorkspace } from "./Invitations.js";

export interface SessionUser {
  login: string;
  tenant: string;
  role: "admin" | "analyst" | "auditor";
}

export function LoginScreen({
  demo,
  onSignedIn,
  onNotify,
}: {
  demo: boolean;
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
        <section className="login-brief">
          <div className="brand"><BrandMark /><span className="brand-title">ReconcileX</span></div>
          <div className="login-message">
            <h1>From invoice to<br/><em>bank deposit.</em></h1>
            <p>Match payments, investigate differences and trace every posting in one workspace.</p>
          </div>
          <Contours />
        </section>
        <div className="login-card">
          <div>
            <h2 className="page-title">Sign in</h2>
            <p>Enter your workspace credentials to continue.</p>
          </div>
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
                if (/mfa/i.test(msg)) setMfaNeeded(true);
                setAuthError(msg);
              } finally {
                setAuthBusy(false);
              }
            }}
          >
            <label className="field">
              Username
              <input
                className="input"
                required
                autoComplete="username"
                value={login}
                onChange={(e) => { setLogin(e.target.value); setMfaNeeded(false); setMfaCode(""); setAuthError(""); }}
              />
            </label>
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
              <label className="field">
                MFA / Recovery Code
                <input
                  className="input mono"
                  autoComplete="one-time-code"
                  required
                  autoFocus
                  placeholder="6-digit TOTP or recovery code"
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value)}
                />
              </label>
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

          {demo && (
            <div className="demo-roles">
              <strong>Explore the demo</strong>
              <span>Choose a role to fill in the sign-in form.</span>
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
              <span aria-live="polite">{roleHint ?? "Demo accounts use sample financial records."}</span>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}

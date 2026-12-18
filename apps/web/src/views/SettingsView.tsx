import { InvitePanel } from "../components/Invitations.js";
import { RecoveryPanel } from "../components/AccountRecovery.js";
import { IdentityLifecyclePanel } from "../components/IdentityLifecycle.js";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Lock, Unlock } from "lucide-react";
import { useState } from "react";
import { apiFetch } from "../lib/api.js";
import type { DensityPreference, ThemePreference, UiPreferences } from "../lib/preferences.js";

interface ActiveSession {
  id: string;
  issuedAt: string;
  expiresAt: string;
  current: boolean;
}

interface PeriodRow {
  period: string;
  status: "open" | "closed";
  closedBy: string | null;
  closedAt: string | null;
}

export default function SettingsView({
  user,
  theme,
  themePreference = theme,
  density = "comfortable",
  onToggleTheme,
  onUpdatePrefs,
}: {
  user: { login: string; tenant: string; role: string };
  theme: "light" | "dark";
  themePreference?: ThemePreference;
  density?: DensityPreference;
  onToggleTheme: () => void;
  onUpdatePrefs?: (patch: Partial<UiPreferences>) => void;
}) {
  const qc = useQueryClient();
  const [periodInput, setPeriodInput] = useState(
    new Date().toISOString().slice(0, 7),
  );
  const [periodMsg, setPeriodMsg] = useState("");

  const sessions = useQuery({
    queryKey: ["sessions"],
    queryFn: ({ signal }) => apiFetch<ActiveSession[]>("sessions", { signal }),
  });
  const [selectedSession, setSelectedSession] = useState<string | null>(null);
  const revoke = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`sessions/${id}/revoke`, { method: "POST" }),
    onSuccess: async () => {
      setSelectedSession(null);
      await qc.invalidateQueries({ queryKey: ["sessions"] });
    },
  });
  const periods = useQuery({
    queryKey: ["periods"],
    queryFn: ({ signal }) => apiFetch<PeriodRow[]>("periods", { signal }),
  });

  const periodMut = useMutation({
    mutationFn: (vars: { period: string; status: "open" | "closed" }) =>
      apiFetch(`periods/${vars.period}/status`, {
        body: { status: vars.status },
      }),
    onSuccess: (_d, vars) => {
      void qc.invalidateQueries({ queryKey: ["periods"] });
      setPeriodMsg(`Period ${vars.period} is now ${vars.status}`);
    },
    onError: (e: Error) => setPeriodMsg(e.message),
  });

  return (
    <>
      <div className="page-header">
        <div>
          <h2 className="page-title">Workspace settings</h2>
          <span className="page-sub">
            Manage access, appearance and accounting periods.
          </span>
        </div>
      </div>

      <div className="settings-layout">
        <nav className="settings-rail" aria-label="Settings sections">
          <a href="#sec-workspace">Workspace &amp; Display</a>
          {user.role === "admin" && <a href="#sec-team">Team members</a>}
          {__WORKSPACE_MODULES__.identity && <a href="#sec-security">Security &amp; MFA</a>}
          <a href="#sec-sessions">Active Sessions</a>
          <a href="#sec-periods">Period Locks</a>
          <a href="#sec-shortcuts">Shortcuts</a>
        </nav>

        <div className="settings-stack">
      <div
        id="sec-workspace"
        className="card"
        style={{ display: "flex", flexDirection: "column", gap: 12 }}
      >
        <div className="row-between">
          <div>
            <strong>Workspace</strong>
            <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
              Records are isolated by workspace.
            </div>
          </div>
          <span className="badge badge-neutral mono">{user.tenant}</span>
        </div>
        <div className="row-between">
          <div>
            <strong>Signed in as</strong>
            <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
              Role-based access control ({user.role})
            </div>
          </div>
          <span className="badge badge-neutral mono">
            {user.login} · {user.role}
          </span>
        </div>
        <div className="row-between">
          <div>
            <strong>Appearance</strong>
            <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
              Follow OS preference or override light/dark theme persistently
            </div>
          </div>
          {onUpdatePrefs ? (
            <div className="segmented-control" role="group" aria-label="Theme preference">
              {(["system", "light", "dark"] as const).map((opt) => (
                <button
                  key={opt}
                  type="button"
                  aria-pressed={themePreference === opt}
                  className={`segmented-btn ${themePreference === opt ? "active" : ""}`}
                  onClick={() => onUpdatePrefs({ theme: opt })}
                >
                  {opt[0]!.toUpperCase() + opt.slice(1)}
                </button>
              ))}
            </div>
          ) : (
            <button className="btn" onClick={onToggleTheme}>
              Current: {theme === "dark" ? "Dark" : "Light"} (Toggle)
            </button>
          )}
        </div>
        {onUpdatePrefs && (
          <div className="row-between">
            <div>
              <strong>Table &amp; Workbench Density</strong>
              <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
                Adjust financial table row height and card spacing
              </div>
            </div>
            <div className="segmented-control" role="group" aria-label="Table density">
              {(["comfortable", "compact"] as const).map((opt) => (
                <button
                  key={opt}
                  type="button"
                  aria-pressed={density === opt}
                  className={`segmented-btn ${density === opt ? "active" : ""}`}
                  onClick={() => onUpdatePrefs({ density: opt })}
                >
                  {opt[0]!.toUpperCase() + opt.slice(1)}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      <div id="sec-team" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        {user.role === "admin" && <InvitePanel />}
        {user.role === "admin" && __WORKSPACE_MODULES__.recovery && <RecoveryPanel />}
      </div>
      {__WORKSPACE_MODULES__.identity && <div id="sec-security" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <IdentityLifecyclePanel user={user} />
      </div>}
      <section id="sec-sessions" className="card" aria-label="Active sessions">
        <h3>
          <strong>Active sessions</strong>
        </h3>
        {sessions.isPending ? (
          <p>Loading sessions…</p>
        ) : sessions.isError ? (
          <button className="btn" onClick={() => void sessions.refetch()}>
            Could not load sessions. Retry
          </button>
        ) : (
          sessions.data.map((session) => (
            <div
              key={session.id}
              className="hairline-row"
              style={{ flexWrap: "wrap" }}
            >
              <div>
                <b>{session.current ? "This session" : "Other session"}</b>
                <div>
                  Started {new Date(session.issuedAt).toLocaleString()} ·
                  Expires {new Date(session.expiresAt).toLocaleTimeString()}
                </div>
              </div>
              {!session.current &&
                (selectedSession === session.id ? (
                  <div className="row-gap">
                    <button
                      className="btn btn-sm"
                      disabled={revoke.isPending}
                      onClick={() => setSelectedSession(null)}
                    >
                      Cancel
                    </button>
                    <button
                      className="btn btn-primary btn-sm"
                      disabled={revoke.isPending}
                      onClick={() => revoke.mutate(session.id)}
                    >
                      Confirm sign out
                    </button>
                  </div>
                ) : (
                  <button
                    className="btn btn-sm"
                    onClick={() => {
                      revoke.reset();
                      setSelectedSession(session.id);
                    }}
                  >
                    Sign out session
                  </button>
                ))}
            </div>
          ))
        )}
        {revoke.isError && <p role="alert">{revoke.error.message}</p>}
        {revoke.isSuccess && <p role="status">Session closed.</p>}
      </section>

      <div
        id="sec-periods"
        className="card"
        style={{ display: "flex", flexDirection: "column", gap: 12 }}
      >
        <div className="row-between">
          <div>
            <strong>Accounting Period Locks</strong>
            <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
              Closed periods block new journal postings in PostgreSQL
            </div>
          </div>
          {user.role === "admin" && (
            <div className="row-gap">
              <input
                className="input mono"
                style={{ width: 110 }}
                value={periodInput}
                onChange={(e) => setPeriodInput(e.target.value)}
                placeholder="YYYY-MM"
              />
              <button
                className="btn btn-sm"
                disabled={periodMut.isPending}
                onClick={() =>
                  periodMut.mutate({ period: periodInput, status: "closed" })
                }
              >
                <Lock size={13} /> Close
              </button>
              <button
                className="btn btn-sm"
                disabled={periodMut.isPending}
                onClick={() =>
                  periodMut.mutate({ period: periodInput, status: "open" })
                }
              >
                <Unlock size={13} /> Reopen
              </button>
            </div>
          )}
        </div>
        {periodMsg && <div className="toast">{periodMsg}</div>}
        {(periods.data ?? []).length === 0 ? (
          <div style={{ fontSize: 13, color: "var(--text-subtle)" }}>
            All accounting periods are currently open.
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {(periods.data ?? []).map((p) => (
              <div
                key={p.period}
                className="row-between"
                style={{
                  padding: "6px 10px",
                  background: "var(--bg-subtle)",
                  borderRadius: 6,
                }}
              >
                <span className="mono">{p.period}</span>
                <span
                  className={`badge ${p.status === "closed" ? "badge-danger" : "badge-success"}`}
                >
                  {p.status} {p.closedBy ? `by ${p.closedBy}` : ""}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div id="sec-shortcuts" className="card">
        <strong style={{ display: "block", marginBottom: 8 }}>
          Keyboard Shortcuts
        </strong>
        <div
          style={{
            fontSize: 13,
            color: "var(--text-muted)",
            display: "flex",
            flexDirection: "column",
            gap: 6,
          }}
        >
          <div>
            <kbd>Ctrl+K</kbd> / <kbd>Cmd+K</kbd> — Open Command Palette &amp; live financial search
          </div>
          <div>
            <kbd>Ctrl+\</kbd> / <kbd>Cmd+\</kbd> — Switch between navigation icons and labels
          </div>
          <div>
            <kbd>↑</kbd> / <kbd>↓</kbd> or <kbd>J</kbd> / <kbd>K</kbd> — Step through Reconciliation proposals
          </div>
          <div>
            <kbd>←</kbd> / <kbd>→</kbd> — Step across OCR words in Document Review
          </div>
          <div>
            <kbd>ESC</kbd> — Close active dialog, popover, or palette
          </div>
        </div>
      </div>
        </div>
      </div>
    </>
  );
}

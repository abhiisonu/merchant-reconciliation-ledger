import { JoinWorkspace } from "./components/Invitations.js";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  Clock,
  FileUp,
  History,
  Layers,
  LayoutDashboard,
  ListTree,
  LogOut,
  Moon,
  Search,
  Settings,
  ShieldCheck,
  Sun,
  X,
} from "lucide-react";
import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { CommandPalette, type CommandItem } from "./components/CommandPalette.js";
import { ErrorBoundary } from "./components/ErrorBoundary.js";
import { apiFetch } from "./lib/api.js";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "./style.css";

const DashboardView = lazy(() => import("./views/DashboardView.js"));
const ReconciliationView = lazy(() => import("./views/ReconciliationView.js"));
const ExceptionsView = lazy(() => import("./views/ExceptionsView.js"));
const LedgerView = lazy(() => import("./views/LedgerView.js"));
const AccountsView = lazy(() => import("./views/AccountsView.js"));
const SubledgerView = lazy(() => import("./views/SubledgerView.js"));
const ImportView = lazy(() => import("./views/ImportView.js"));
const AuditView = lazy(() => import("./views/AuditView.js"));
const JobsView = lazy(() => import("./views/JobsView.js"));
const IntegrityView = lazy(() => import("./views/IntegrityView.js"));
const SettingsView = lazy(() => import("./views/SettingsView.js"));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      gcTime: 5 * 60_000,
      staleTime: 10_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

interface SessionUser {
  login: string;
  tenant: string;
  role: "admin" | "analyst" | "auditor";
}

const NAV_GROUPS = [
  {
    label: "Operations",
    items: [
      { id: "dashboard", label: "Overview", icon: LayoutDashboard },
      { id: "reconciliation", label: "Reconciliation", icon: CheckSquare },
      { id: "exceptions", label: "Exceptions", icon: AlertCircle },
      { id: "import", label: "Import CSV", icon: FileUp },
    ],
  },
  {
    label: "Accounting",
    items: [
      { id: "ledger", label: "Ledger & Trial Balance", icon: BookOpen },
      { id: "accounts", label: "Chart of Accounts", icon: ListTree },
      { id: "subledger", label: "Invoices & Payments", icon: Layers },
    ],
  },
  {
    label: "Governance",
    items: [
      { id: "audit", label: "Audit & Reversals", icon: History },
      { id: "jobs", label: "Background Jobs", icon: Clock },
      { id: "integrity", label: "Integrity Checks", icon: ShieldCheck },
      { id: "settings", label: "Settings", icon: Settings },
    ],
  },
] as const;

function AppShell() {
  const [user, setUser] = useState<SessionUser | null | undefined>(undefined);
  const [tab, setTab] = useState<string>("dashboard");
  const [theme, setTheme] = useState<"light" | "dark">(() => {
    try {
      const saved = localStorage.getItem("rx-theme");
      if (saved === "light" || saved === "dark") return saved;
    } catch {
      // ignore storage failure
    }
    return "light";
  });
  const [cmdOpen, setCmdOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [toast, setToast] = useState<{ msg: string; isError?: boolean } | null>(null);
  const userMenuRef = useRef<HTMLDivElement>(null);

  const [joining, setJoining] = useState(false);
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [authBusy, setAuthBusy] = useState(false);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", theme === "dark" ? "#09090b" : "#f8f8fa");
  }, [theme]);

  const {data: loginOptions}=useQuery({queryKey:["login-options"],queryFn:()=>apiFetch<{demo:boolean}>("login-options"),staleTime:Infinity});
  const demo=loginOptions?.demo??false;
  const { data: dashCounts } = useQuery({
    queryKey: ["dashboard"],
    enabled: Boolean(user),
    queryFn: ({ signal }) =>
      apiFetch<{
        stats: { pending_proposals: string; open_exceptions: string };
      }>("dashboard", { signal }),
  });

  const notify = (msg: string, isError?: boolean) => {
    setToast({ msg, isError });
    setTimeout(() => setToast((cur) => (cur?.msg === msg ? null : cur)), 4500);
  };

  const toggleTheme = () => {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    try {
      localStorage.setItem("rx-theme", next);
    } catch {
      // ignore
    }
    document.documentElement.dataset.theme = next;
  };

  useEffect(() => {
    apiFetch<SessionUser>("me")
      .then((u) => setUser(u))
      .catch(() => setUser(null));
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        if (!user || document.querySelector("dialog[open]:not(.command-dialog)")) return;
        e.preventDefault();
        setCmdOpen((o) => !o);
      } else if (e.key === "Escape") {
        setUserMenuOpen(false);
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) {
        setUserMenuOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("mousedown", onMouseDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("mousedown", onMouseDown);
    };
  }, [user]);

  useEffect(() => {
    window.scrollTo(0, 0);
    document.querySelector(".nav-btn.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [tab, user]);

  if (user === undefined) {
    return (
      <div className="login-shell">
        <div className="card">Loading Merchant Ledger…</div>
      </div>
    );
  }

  if (user === null) {
    const roleHint =
      login === "admin"
        ? "Full period lock, ledger posting & workspace governance"
        : login === "auditor"
          ? "Strict read-only inspection & cryptographic audit verification"
          : "CSV import, reconciliation engine & sub-ledger operations";
    return (
      <main className="login-shell">
        <div className="login-split">
          <section className="login-brief">
            <div className="row-gap">
              <span className="brand-mark" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                  <path d="M2.5 5h11M2.5 11h11M5.5 2.5v11M10.5 2.5v11" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                </svg>
              </span>
              <div>
                <div className="brand-title" style={{ fontSize: 17 }}>Merchant Reconciliation Ledger</div>
                <div className="brand-sub">Double-Entry Ledger &amp; Deterministic Reconciliation</div>
              </div>
            </div>
            <h1 className="login-title">
              Reconcile every payment down to the paise.
            </h1>
            <p style={{ margin: 0, fontSize: 15, color: "var(--text-muted)", lineHeight: 1.6 }}>
              Match invoices with receipts, review exceptions and trace each posting back to its source.
            </p>
            <div className="login-brief-list">
              <div className="login-brief-item">
                <ShieldCheck size={17} style={{ flexShrink: 0, marginTop: 2 }} />
                <div>
                  <strong>Balanced journals</strong>
                  <div style={{ color: "var(--text-muted)", fontSize: 13.5 }}>
                    Post only when debits and credits agree.
                  </div>
                </div>
              </div>
              <div className="login-brief-item">
                <CheckSquare size={17} style={{ flexShrink: 0, marginTop: 2 }} />
                <div>
                  <strong>Explainable matches</strong>
                  <div style={{ color: "var(--text-muted)", fontSize: 13.5 }}>
                    Review the matching rule and evidence before approval.
                  </div>
                </div>
              </div>
              <div className="login-brief-item">
                <Clock size={17} style={{ flexShrink: 0, marginTop: 2 }} />
                <div>
                  <strong>Background reconciliation</strong>
                  <div style={{ color: "var(--text-muted)", fontSize: 13.5 }}>
                    Queue a run and follow its progress in Background Jobs.
                  </div>
                </div>
              </div>
            </div>
          </section>

          <div className="card login-card">
            <div className="row-between">
              <h2 className="page-title">Sign in</h2>
              {demo&&<span className="badge badge-neutral mono">Synthetic demo</span>}
            </div>

            <form
              style={{ display: "flex", flexDirection: "column", gap: 13 }}
              onSubmit={async (e) => {
                e.preventDefault();
                setAuthBusy(true);
                try {
                  await apiFetch("login", { body: { login, password } });
                  const me = await apiFetch<SessionUser>("me");
                  setPassword("");
                  setUser(me);
                } catch (err) {
                  notify((err as Error).message, true);
                } finally {
                  setAuthBusy(false);
                }
              }}
            >
              <label className="field">
                Username
                <input
                  className="input"
                  required autoComplete="username"
                  value={login}
                  onChange={(e) => setLogin(e.target.value)}
                />
              </label>
              <label className="field">
                Password
                <input
                  className="input"
                  type="password" required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </label>
              <button className="btn btn-primary" disabled={authBusy} style={{ padding: "9px 14px" }}>
                {authBusy ? "Signing in…" : "Sign in to Workspace"}
              </button>
            </form>
            <button className="btn" onClick={()=>setJoining(true)}>Join with invitation</button>
            {joining&&<JoinWorkspace close={()=>setJoining(false)} done={name=>{
              setJoining(false);setLogin(name);setPassword("");notify("Workspace joined. Sign in with your new password.");
            }}/>}

            {demo&&<div style={{ fontSize: 12, color: "var(--text-muted)", display: "flex", flexDirection: "column", gap: 7, borderTop: "1px solid var(--border)", paddingTop: 12 }}>
              <div className="row-between">
                <span>Select a demo role to fill both fields.</span>
              </div>
              <div className="segmented-control" role="group" aria-label="Demo profiles">
                {(["admin", "analyst", "auditor"] as const).map((roleName) => (
                  <button
                    key={roleName}
                    aria-pressed={login === roleName}
                    className={`segmented-btn ${login === roleName ? "active" : ""}`}
                    type="button"
                    onClick={() => {
                      setLogin(roleName);
                      setPassword("synthetic-demo");
                    }}
                  >
                    {roleName}
                  </button>
                ))}
              </div>
              <span style={{ fontSize: 11.5, color: "var(--text-subtle)" }}>{roleHint}</span>
            </div>}

            {toast && (
              <div className="toast-viewport" role="status" aria-live="polite">
                <div className={`toast ${toast.isError ? "toast-error" : ""}`}>
                  {toast.isError ? <AlertCircle size={16} /> : <CheckCircle2 size={16} style={{ color: "var(--success)" }} />}
                  <span>{toast.msg}</span>
                  <button className="toast-close" onClick={() => setToast(null)} aria-label="Dismiss notification">
                    <X size={14} />
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </main>
    );
  }

  const readOnly = user.role === "auditor";
  const pendingCount = Number(dashCounts?.stats.pending_proposals ?? 0);
  const exceptionCount = Number(dashCounts?.stats.open_exceptions ?? 0);

  const commands: CommandItem[] = [
    ...NAV_GROUPS.flatMap((g) =>
      g.items.map((item) => ({
        id: item.id,
        label: item.label,
        group: g.label,
        action: () => setTab(item.id),
      })),
    ),
    {
      id: "theme",
      label: `Switch to ${theme === "dark" ? "Light" : "Dark"} Theme`,
      group: "Appearance",
      action: toggleTheme,
    },
  ];

  const activeTitle =
    NAV_GROUPS.flatMap((g) => [...g.items]).find((i) => i.id === tab)?.label ??
    "Merchant Ledger";

  return (
    <div className="app-shell">
      <nav className="sidebar" aria-label="Workspace navigation">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
              <path d="M2.5 5h11M2.5 11h11M5.5 2.5v11M10.5 2.5v11" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </span>
          <div>
            <div className="brand-title">Merchant Ledger</div>
            <div className="brand-sub">Reconciliation</div>
          </div>
        </div>

        {NAV_GROUPS.map((group) => (
          <div className="nav-group" key={group.label}>
            <div className="nav-label">{group.label}</div>
            {group.items.map((item) => {
              const Icon = item.icon;
              const badge =
                item.id === "reconciliation" && pendingCount > 0
                  ? pendingCount
                  : item.id === "exceptions" && exceptionCount > 0
                    ? exceptionCount
                    : null;
              return (
                <button
                  key={item.id}
                  aria-current={tab === item.id ? "page" : undefined}
                  className={`nav-btn ${tab === item.id ? "active" : ""}`}
                  onClick={() => setTab(item.id)}
                >
                  <span className="nav-btn-inner">
                    <Icon size={16} aria-hidden="true" />
                    <span>{item.label}</span>
                  </span>
                  {badge !== null && <span className="nav-count">{badge}</span>}
                </button>
              );
            })}
          </div>
        ))}
      </nav>

      <div className="main-col">
        <header className="topbar">
          <div className="topbar-left">
            <h1 className="topbar-title">{activeTitle}</h1>
            {readOnly && <span className="badge badge-warn">Read-only</span>}
          </div>
          <div className="topbar-actions">
            <button className="spotlight-trigger" aria-label="Jump to view" onClick={() => setCmdOpen(true)}>
              <span className="row-gap">
                <Search size={14} />
                <span>Jump to view…</span>
              </span>
              <kbd>{/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K"}</kbd>
            </button>
            <button className="btn btn-sm" onClick={toggleTheme} aria-label="Toggle theme" title="Toggle theme">
              {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
            </button>
            <div className="user-menu-wrap" ref={userMenuRef}>
              <button
                className="user-trigger"
                aria-label={`Account options for ${user.login}`}
                aria-expanded={userMenuOpen}
                aria-haspopup="menu"
                onClick={() => setUserMenuOpen((o) => !o)}
              >
                <span className="user-avatar">{user.login.slice(0, 2)}</span>
                <span>{user.login}</span>
                <ChevronDown size={13} style={{ color: "var(--text-subtle)" }} />
              </button>
              {userMenuOpen && (
                <div className="user-popover" role="menu">
                  <div className="user-popover-head">
                    <strong style={{ fontSize: 13.5 }}>{user.login}</strong>
                    <span style={{ fontSize: 12, color: "var(--text-subtle)", textTransform: "capitalize" }}>
                      {user.role} workspace role
                    </span>
                  </div>
                  <button
                    className="user-popover-item"
                    role="menuitem"
                    onClick={() => {
                      setTab("settings");
                      setUserMenuOpen(false);
                    }}
                  >
                    <Settings size={14} /> Settings
                  </button>
                  <button
                    className="user-popover-item danger"
                    role="menuitem"
                    onClick={async () => {
                      setUserMenuOpen(false);
                      try {
                        await apiFetch("logout", { method: "POST", body: {} });
                        queryClient.clear();
                        setToast(null);
                        setTab("dashboard");
                        setUser(null);
                      } catch (err) {
                        notify((err as Error).message, true);
                      }
                    }}
                  >
                    <LogOut size={14} /> Sign out
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        <main className="content">
          {toast && createPortal(
            <div className="toast-viewport" role="status" aria-live="polite">
              <div className={`toast ${toast.isError ? "toast-error" : ""}`}>
                {toast.isError ? (
                  <AlertCircle size={16} style={{ flexShrink: 0 }} />
                ) : (
                  <CheckCircle2 size={16} style={{ color: "var(--success)", flexShrink: 0 }} />
                )}
                <span>{toast.msg}</span>
                <button className="toast-close" onClick={() => setToast(null)} aria-label="Dismiss notification">
                  <X size={14} />
                </button>
              </div>
            </div>,
            (toast.isError && document.querySelector("dialog[open]")) || document.body,
          )}

          <ErrorBoundary key={tab}>
            <div className="view-stage" key={tab}>
              <Suspense fallback={<div className="card">Loading view…</div>}>
                {tab === "dashboard" && <DashboardView demo={demo} readOnly={readOnly} onNavigate={setTab} onNotify={notify} />}
                {tab === "reconciliation" && <ReconciliationView onNotify={notify} readOnly={readOnly} />}
                {tab === "exceptions" && <ExceptionsView onNotify={notify} readOnly={readOnly} />}
                {tab === "ledger" && <LedgerView onNotify={notify} readOnly={readOnly} />}
                {tab === "accounts" && <AccountsView onNotify={notify} readOnly={readOnly} />}
                {tab === "subledger" && <SubledgerView onNotify={notify} readOnly={readOnly} />}
                {tab === "import" && <ImportView onNotify={notify} readOnly={readOnly} />}
                {tab === "audit" && <AuditView onNotify={notify} readOnly={readOnly} />}
                {tab === "jobs" && <JobsView onNotify={notify} readOnly={readOnly} />}
                {tab === "integrity" && <IntegrityView onNotify={notify} readOnly={readOnly} />}
                {tab === "settings" && (
                  <SettingsView user={user} theme={theme} onToggleTheme={toggleTheme} />
                )}
              </Suspense>
            </div>
          </ErrorBoundary>
        </main>
      </div>

      <CommandPalette open={cmdOpen} onClose={() => setCmdOpen(false)} items={commands} />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <AppShell />
  </QueryClientProvider>,
);

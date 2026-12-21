import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import {
  AlertCircle,
  Bell,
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
  Menu,
  Monitor,
  Moon,
  PanelTopClose,
  PanelTopOpen,
  Search,
  Settings,
  ShieldCheck,
  Sun,
  WifiOff,
  X,
} from "lucide-react";
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { BrandMark } from "./components/BrandMark.js";
import { CommandPalette, type CommandItem } from "./components/CommandPalette.js";
import { ErrorBoundary } from "./components/ErrorBoundary.js";
import { LoginScreen, type SessionUser } from "./components/LoginScreen.js";
import { ApiError, apiFetch, mutationDefaults, setWriteIdentity } from "./lib/api.js";
import {
  applyUiAttributes,
  loadPreferences,
  savePreferences,
  nextTheme, themeNames, themes, type EffectiveTheme,
  type UiPreferences,
} from "./lib/preferences.js";
import { parseRoute, pushRoute, type AppRoute, type ViewId } from "./lib/router.js";
import "@fontsource-variable/ibm-plex-sans";
import "@fontsource-variable/jetbrains-mono";
import "./style.css";
import "./styles/workspace.css";
import "./styles/press.css";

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
    mutations: mutationDefaults,
    queries: {
      gcTime: 5 * 60_000,
      staleTime: 10_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

interface ToastItem {
  id: number;
  msg: string;
  isError?: boolean;
  at: string;
}

const NAV_GROUPS = [
  {
    label: "Operations",
    items: [
      { id: "dashboard", label: "Overview", icon: LayoutDashboard },
      { id: "reconciliation", label: "Reconciliation", icon: CheckSquare },
      { id: "exceptions", label: "Exceptions", icon: AlertCircle },
      { id: "import", label: "Import data", icon: FileUp },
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

function announceSessionChange() {
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel("rupeetrace-session");
  channel.postMessage("changed");
  channel.close();
}

function AppShell() {
  const [user, setUser] = useState<SessionUser | null | undefined>(undefined);
  const [route, setRoute] = useState<AppRoute>(() => parseRoute());
  const [prefs, setPrefs] = useState<UiPreferences>(() => loadPreferences());
  const [effectiveTheme, setEffectiveTheme] = useState<EffectiveTheme>(() =>
    applyUiAttributes(loadPreferences()),
  );
  const [online, setOnline] = useState(() => (typeof navigator !== "undefined" ? navigator.onLine : true));
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [toast, setToast] = useState<ToastItem | null>(null);
  const [toastHost, setToastHost] = useState<Element>(() => document.body);
  const toastTimerRef = useRef<number | null>(null);
  const [history, setHistory] = useState<ToastItem[]>([]);

  const userMenuRef = useRef<HTMLDivElement>(null);
  const drawer = useRef<HTMLDialogElement>(null);
  const [mobile, setMobile] = useState(() => matchMedia("(max-width: 860px)").matches);
  useEffect(() => {
    const media = matchMedia("(max-width: 860px)");
    const sync = () => setMobile(media.matches);
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);
  const notifRef = useRef<HTMLDivElement>(null);

  const updatePrefs = useCallback((patch: Partial<UiPreferences>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      savePreferences(next);
      setEffectiveTheme(applyUiAttributes(next));
      return next;
    });
  }, []);

  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!mq) return;
    const onChange = () => setEffectiveTheme(applyUiAttributes(prefs));
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [prefs]);

  useEffect(() => {
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    const onPopState = () => setRoute(parseRoute());
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("popstate", onPopState);
    };
  }, []);

  const clearSession = useCallback(() => {
    setWriteIdentity(null);
    queryClient.clear();
    setToast(null);
    setHistory([]);
    setCmdOpen(false);
    setUserMenuOpen(false);
    setNotifOpen(false);
    pushRoute({ view: "dashboard" }, true);
    setRoute({ view: "dashboard" });
    setUser(null);
  }, []);

  const signedOut = useCallback(() => {
    clearSession();
    announceSessionChange();
  }, [clearSession]);

  useEffect(() => {
    if (!user) return;
    const channel = typeof BroadcastChannel === "undefined"
      ? null : new BroadcastChannel("rupeetrace-session");
    let controller: AbortController | undefined;
    const checkSession = async () => {
      controller?.abort();
      const request = new AbortController();
      controller = request;
      try {
        const current = await apiFetch<SessionUser>("me", { signal: request.signal });
        if (request.signal.aborted) return;
        if (current.login !== user.login || current.tenant !== user.tenant || current.role !== user.role) {
          clearSession();
          window.location.replace("/");
        }
      } catch (error) {
        if (!request.signal.aborted && error instanceof ApiError && error.status === 401) {
          clearSession();
        }
      }
    };
    channel?.addEventListener("message", checkSession);
    window.addEventListener("focus", checkSession);
    window.addEventListener("online", checkSession);
    window.addEventListener("pageshow", checkSession);
    window.addEventListener("workspace:check-session", checkSession);
    return () => {
      controller?.abort();
      channel?.close();
      window.removeEventListener("focus", checkSession);
      window.removeEventListener("online", checkSession);
      window.removeEventListener("pageshow", checkSession);
      window.removeEventListener("workspace:check-session", checkSession);
    };
  }, [user, clearSession]);

  const navigate = useCallback((view: string, opts?: Omit<AppRoute, "view">) => {
    const next: AppRoute = { view: view as ViewId, ...opts };
    pushRoute(next);
    setRoute(next);
  }, []);

  const { data: loginOptions } = useQuery({
    queryKey: ["login-options"],
    queryFn: () => apiFetch<{ demo: boolean; publicDemo?: boolean }>("login-options"),
    staleTime: Infinity,
  });
  const demo = loginOptions?.demo ?? false;

  const { data: dashCounts } = useQuery({
    queryKey: ["dashboard", "summary"],
    enabled: Boolean(user),
    queryFn: ({ signal }) =>
      apiFetch<{
        stats: { pending_proposals: string; open_exceptions: string; queued_jobs: string };
      }>("dashboard?summary=1", { signal }),
  });

  const notify = useCallback((msg: string, isError?: boolean) => {
    const item: ToastItem = {
      id: Date.now() + Math.floor(Math.random() * 1000),
      msg,
      isError,
      at: new Date().toLocaleTimeString(),
    };
    setToast(item);
    setHistory((prev) => [item, ...prev].slice(0, 15));
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToast((cur) => (cur?.id === item.id ? null : cur));
      toastTimerRef.current = null;
    }, 4500);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!toast) {
      setToastHost(document.body);
      return;
    }
    const syncHost = () => {
      setToastHost(document.querySelector("dialog[open]") || document.body);
    };
    syncHost();
    const obs = new MutationObserver(syncHost);
    obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["open"] });
    return () => obs.disconnect();
  }, [toast]);

  const cycleTheme = useCallback(() => {
    const order = themes;
    const next = order[(order.indexOf(prefs.theme) + 1) % order.length] ?? "light";
    updatePrefs({ theme: next });
  }, [prefs.theme, updatePrefs]);

  const switchTheme = useCallback(() => {
    updatePrefs({ theme: nextTheme(effectiveTheme) });
  }, [effectiveTheme, updatePrefs]);

  const loadSession = useCallback((signal?: AbortSignal) => {
    setSessionError(null);
    apiFetch<SessionUser>("me", { signal })
      .then((u) => {
        if (signal?.aborted) return;
        setWriteIdentity(u);
        setUser(u);
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (err instanceof ApiError && err.status === 401) {
          setUser(null);
          return;
        }
        setSessionError(err instanceof Error ? err.message : "Could not reach workspace API.");
      });
  }, []);

  useEffect(() => {
    const ctrl = new AbortController();
    loadSession(ctrl.signal);
    return () => ctrl.abort();
  }, [loadSession]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        if (!user || document.querySelector("dialog[open]:not(.command-dialog)")) return;
        e.preventDefault();
        setCmdOpen((o) => !o);
      } else if ((e.ctrlKey || e.metaKey) && e.key === "\\") {
        if (!user) return;
        e.preventDefault();
        updatePrefs({ sidebarCollapsed: !prefs.sidebarCollapsed });
      } else if (e.key === "Escape") {
        setUserMenuOpen(false);
        setNotifOpen(false);
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) {
        setUserMenuOpen(false);
      }
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setNotifOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("mousedown", onMouseDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("mousedown", onMouseDown);
    };
  }, [user, prefs.sidebarCollapsed, updatePrefs]);

  useEffect(() => {
    document.title = user
      ? (NAV_GROUPS.map(group => group.items.find(item => item.id === route.view)?.label).find(Boolean) ?? "Overview") + " · RupeeTrace"
      : "Sign in · RupeeTrace";
    window.scrollTo(0, 0);
    document.querySelector(".nav-btn.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [route.view, user]);

  const commands: CommandItem[] = useMemo(
    () => [
      ...NAV_GROUPS.flatMap((g) =>
        g.items.map((item) => ({
          id: item.id,
          label: item.label,
          group: g.label,
          action: () => navigate(item.id),
        })),
      ),
      {
        id: "theme",
        label: `Switch to ${themeNames[nextTheme(effectiveTheme)]} Theme`,
        group: "Preferences",
        action: switchTheme,
      },
      {
        id: "density",
        label: `Use ${prefs.density === "compact" ? "Comfortable" : "Compact"} Table Density`,
        group: "Preferences",
        action: () => updatePrefs({ density: prefs.density === "compact" ? "comfortable" : "compact" }),
      },
      {
        id: "sidebar",
        label: prefs.sidebarCollapsed ? "Expand Navigation Sidebar" : "Collapse Navigation Sidebar",
        group: "Preferences",
        action: () => updatePrefs({ sidebarCollapsed: !prefs.sidebarCollapsed }),
      },
    ],
    [effectiveTheme, prefs.density, prefs.sidebarCollapsed, navigate, switchTheme, updatePrefs],
  );

  if (user === undefined) {
    if (sessionError) {
      return (
        <div className="login-shell">
          <div className="card" role="alert" style={{ width: "min(380px, 92vw)", textAlign: "center" }}>
            <h2 style={{ marginTop: 0, fontSize: 18 }}>Workspace unavailable</h2>
            <p className="page-sub" style={{ marginBottom: 16 }}>{sessionError}</p>
            <button className="btn btn-primary" onClick={() => loadSession()}>Retry connection</button>
          </div>
        </div>
      );
    }
    return (
      <div className="login-shell">
        <div className="card" style={{ width: 280, textAlign: "center" }}>
          <div className="skeleton" style={{ height: 18, marginBottom: 10 }} />
          <div className="skeleton" style={{ width: "65%", margin: "0 auto" }} />
        </div>
      </div>
    );
  }

  if (user === null) {
    return (
      <>
        <LoginScreen
          demo={demo}
          publicDemo={loginOptions?.publicDemo ?? false}
          onSignedIn={(me) => {
            setWriteIdentity(me);
            announceSessionChange();
            setUser(me);
            setHistory([]);
          }}
          onNotify={notify}
        />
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
      </>
    );
  }

  const readOnly = user.role === "auditor";
  const pendingCount = Number(dashCounts?.stats.pending_proposals ?? 0);
  const exceptionCount = Number(dashCounts?.stats.open_exceptions ?? 0);
  const queuedCount = Number(dashCounts?.stats.queued_jobs ?? 0);


  let activeTitle = "Overview";
  for (const g of NAV_GROUPS) {
    const match = g.items.find((i) => i.id === route.view);
    if (match) {

      activeTitle = match.label;
      break;
    }
  }

  const shortLabels: Record<string,string> = {
    ledger: "Ledger", accounts: "Accounts", subledger: "Subledger",
    audit: "Audit", jobs: "Jobs", integrity: "Integrity", import: "Import"
  };

  const navigation = (
      <nav className="sidebar" aria-label="Workspace navigation">
        <div className="brand-row">
          <div className="brand">
            <BrandMark />
            <div className="brand-text">
              <div className="brand-title">RupeeTrace</div>
              <div className="brand-sub">
                <span className="tenant-dot" aria-hidden="true" />
                <span>{user.tenant} ledger</span>
              </div>
            </div>
          </div>
          {mobile && <button className="drawer-close" aria-label="Close navigation" onClick={() => drawer.current?.close()}><X size={20}/></button>}
        </div>

        <div className="sidebar-scroll">
          {NAV_GROUPS.map((group) => (
            <div className="nav-group" key={group.label} role="group" aria-label={group.label}>
              <span className="nav-heading" aria-hidden="true">{group.label}</span>
              {group.items.map((item) => {
                const Icon = item.icon;
                const badge =
                  item.id === "reconciliation" && pendingCount > 0
                    ? pendingCount
                    : item.id === "exceptions" && exceptionCount > 0
                      ? exceptionCount
                      : item.id === "jobs" && queuedCount > 0
                        ? queuedCount
                        : null;
                return (
                  <button
                    key={item.id}
                    aria-current={route.view === item.id ? "page" : undefined}
                    title={item.label}
                    className={`nav-btn ${route.view === item.id ? "active" : ""}`}
                    aria-label={item.label}
                    onClick={() => { drawer.current?.close(); navigate(item.id); }}
                  >
                    <span className="nav-btn-inner">
                      <Icon size={17} strokeWidth={1.9} aria-hidden="true" style={{ flexShrink: 0 }} />
                      <span className="nav-btn-text">{mobile ? item.label : shortLabels[item.id] ?? item.label}</span>
                    </span>
                    {badge !== null && <span className="nav-count">{badge}</span>}
                  </button>
                );
              })}
            </div>
          ))}
        </div>

        <div className="sidebar-footer">
          <span className="mono" style={{ fontSize: 12.5, color: "var(--text-subtle)", whiteSpace: "nowrap" }}>
            INR · {demo ? "Demo" : "Workspace"}
          </span>
          <span className={online ? "badge badge-success" : "badge badge-warn"} style={{ padding: "2px 8px", fontSize: 12.5 }}>
            {online ? "Online" : "Offline"}
          </span>
        </div>
      </nav>
  );
  return (
    <div className={`app-shell ${!mobile && prefs.sidebarCollapsed ? "sidebar-collapsed" : ""}`}>
      <a className="skip-nav" href="#workspace">Skip to content</a>
      {mobile ? (
        <dialog ref={drawer} className="nav-drawer" aria-label="Navigation" onClick={e => {
          if (e.target === e.currentTarget) drawer.current?.close();
        }}>{navigation}</dialog>
      ) : null}


      <div className="main-col">
        <header className="topbar">
          <div className="topbar-left">
            {mobile && <button className="btn-ghost-icon" aria-label="Open navigation" onClick={() => drawer.current?.showModal()}><Menu size={20}/></button>}
            <button
              type="button"
              className="btn-ghost-icon sidebar-toggle-desktop"
              onClick={() => updatePrefs({ sidebarCollapsed: !prefs.sidebarCollapsed })}
              aria-label={prefs.sidebarCollapsed ? "Expand navigation" : "Collapse navigation"}
              title={prefs.sidebarCollapsed ? "Expand navigation (Ctrl+\\)" : "Collapse navigation (Ctrl+\\)"}
            >
              {prefs.sidebarCollapsed ? <PanelTopOpen size={15} /> : <PanelTopClose size={15} />}
            </button>
            <div className="brand"><BrandMark/><span className="brand-title">RupeeTrace</span></div>
            {(!demo || user.tenant.toLowerCase() !== "demo") && <span className="workspace-id">{user.tenant}</span>}
            <h1 className="sr-only">{activeTitle}</h1>
            {readOnly && <span className="badge badge-warn">Read-only</span>}
          </div>

          <div className="topbar-center">
            <button className="spotlight-trigger" aria-label="Jump to view" onClick={() => setCmdOpen(true)}>
              <span className="row-gap" style={{ minWidth: 0 }}>
                <Search size={14} style={{ flexShrink: 0 }} />
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  Search workspace
                </span>
              </span>
              <kbd>{/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K"}</kbd>
            </button>
          </div>

          <div className="topbar-actions">
            <div className="user-menu-wrap" ref={notifRef}>
              <button
                type="button"
                className="btn-ghost-icon"
                aria-label="Notifications"
                aria-expanded={notifOpen}
                onClick={() => setNotifOpen((o) => !o)}
                title="Recent activity feed"
              >
                <Bell size={15} />
                {history.length > 0 && <span className="bell-dot" aria-hidden="true" />}
              </button>
              {notifOpen && (
                <div className="popover-panel notif-panel" role="region" aria-label="Recent notifications">
                  <div className="row-between" style={{ padding: "4px 6px 8px", borderBottom: "1px solid var(--border)" }}>
                    <strong style={{ fontSize: 14 }}>Activity Feed</strong>
                    {history.length > 0 && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ height: 28, fontSize: 12.5 }}
                        onClick={() => setHistory([])}
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  {history.length === 0 ? (
                    <div style={{ padding: 16, fontSize: 14, color: "var(--text-muted)", textAlign: "center" }}>
                      No recent actions in this session.
                    </div>
                  ) : (
                    history.map((item) => (
                      <div key={item.id} className="hairline-row" style={{ padding: "8px 6px", fontSize: 14 }}>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ color: item.isError ? "var(--danger)" : "var(--text)", fontWeight: 500 }}>
                            {item.msg}
                          </div>
                          <div className="mono" style={{ fontSize: 12.5, color: "var(--text-muted)" }}>{item.at}</div>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>

            <button
              className="btn-ghost-icon"
              onClick={switchTheme}
              aria-label="Toggle theme"
              title={`${themeNames[effectiveTheme]} · Switch to ${themeNames[nextTheme(effectiveTheme)]}`}
            >
              {effectiveTheme === "oled" ? <Sun size={17} /> : effectiveTheme === "dark" ? <Monitor size={17} /> : <Moon size={17} />}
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
                <div className="popover-panel" role="menu">
                  <div className="user-popover-head">
                    <strong style={{ fontSize: 15 }}>{user.login}</strong>
                    <span style={{ fontSize: 13.5, color: "var(--text-muted)", textTransform: "capitalize" }}>
                      {user.role} · Tenant {user.tenant}
                    </span>
                  </div>
                  <button
                    className="user-popover-item"
                    role="menuitem"
                    onClick={cycleTheme}
                  >
                    <span className="user-popover-item-left">
                      <Monitor size={14} /> Appearance
                    </span>
                    <span className="mono" style={{ fontSize: 13, color: "var(--text-muted)", textTransform: "capitalize" }}>
                      {themeNames[prefs.theme]}
                    </span>
                  </button>
                  <button
                    className="user-popover-item"
                    role="menuitem"
                    onClick={() =>
                      updatePrefs({ density: prefs.density === "compact" ? "comfortable" : "compact" })
                    }
                  >
                    <span className="user-popover-item-left">
                      <Layers size={14} /> Table Density
                    </span>
                    <span className="mono" style={{ fontSize: 13, color: "var(--text-muted)", textTransform: "capitalize" }}>
                      {prefs.density}
                    </span>
                  </button>
                  <button
                    className="user-popover-item"
                    role="menuitem"
                    onClick={() => {
                      navigate("settings");
                      setUserMenuOpen(false);
                    }}
                  >
                    <span className="user-popover-item-left">
                      <Settings size={14} /> Settings
                    </span>
                  </button>
                  <button
                    className="user-popover-item danger"
                    role="menuitem"
                    onClick={async () => {
                      setUserMenuOpen(false);
                      try {
                        await apiFetch("logout", { method: "POST", body: {} });
                        signedOut();
                      } catch (err) {
                        notify((err as Error).message, true);
                      }
                    }}
                  >
                    <span className="user-popover-item-left">
                      <LogOut size={14} /> Sign out
                    </span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>
        {!mobile && navigation}

        {!online && (
          <div className="offline-banner" role="alert">
            <WifiOff size={15} />
            <span>You’re offline. You can view cached data. Reconnect and submit changes again.</span>
          </div>
        )}

        <main id="workspace" tabIndex={-1} className="content">
          {toast &&
            createPortal(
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
              toastHost.isConnected ? toastHost : document.body,
            )}

          <ErrorBoundary key={route.view}>
            <div className="view-stage" key={route.view}>
              <Suspense
                fallback={
                  <div className="card">
                    <div className="skeleton" style={{ width: "36%", height: 20, marginBottom: 12 }} />
                    <div className="skeleton" style={{ width: "85%", marginBottom: 8 }} />
                    <div className="skeleton" style={{ width: "70%" }} />
                  </div>
                }
              >
                {route.view === "dashboard" && (
                  <DashboardView demo={demo || !!loginOptions?.publicDemo} readOnly={readOnly} onNavigate={navigate} onNotify={notify} />
                )}
                {route.view === "reconciliation" && <ReconciliationView onNotify={notify} readOnly={readOnly} />}
                {route.view === "exceptions" && <ExceptionsView onNotify={notify} readOnly={readOnly} />}
                {route.view === "ledger" && <LedgerView onNotify={notify} readOnly={readOnly} />}
                {route.view === "accounts" && <AccountsView onNotify={notify} readOnly={readOnly} />}
                {route.view === "subledger" && (
                  <SubledgerView
                    onNotify={notify}
                    readOnly={readOnly}
                    initialSubtab={route.subtab}
                    initialSearch={route.search}
                  />
                )}
                {route.view === "import" && (
                  <ImportView
                    profileScope={{ login: user.login, tenant: user.tenant }}
                    onNotify={notify}
                    readOnly={readOnly}
                  />
                )}
                {route.view === "audit" && <AuditView onNotify={notify} readOnly={readOnly} />}
                {route.view === "jobs" && <JobsView onNotify={notify} readOnly={readOnly} />}
                {route.view === "integrity" && <IntegrityView onNotify={notify} readOnly={readOnly} />}
                {route.view === "settings" && (
                  <SettingsView
                    user={user}
                    theme={effectiveTheme}
                    themePreference={prefs.theme}
                    density={prefs.density}
                    onToggleTheme={switchTheme}
                    onUpdatePrefs={updatePrefs}
                    onSignedOut={signedOut}
                  />
                )}
              </Suspense>
            </div>
          </ErrorBoundary>
        </main>
      </div>

      <CommandPalette
        open={cmdOpen}
        onClose={() => setCmdOpen(false)}
        items={commands}
        onNavigateSearch={(view, subtab, search) => navigate(view, { subtab, search })}
      />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <AppShell />
  </QueryClientProvider>,
);

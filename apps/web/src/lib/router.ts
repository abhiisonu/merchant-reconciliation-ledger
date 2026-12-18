export const VALID_VIEWS = [
  "dashboard",
  "reconciliation",
  "exceptions",
  "import",
  "ledger",
  "accounts",
  "subledger",
  "audit",
  "jobs",
  "integrity",
  "settings",
] as const;

export type ViewId = (typeof VALID_VIEWS)[number];

export interface AppRoute {
  view: ViewId;
  subtab?: string;
  status?: string;
  search?: string;
}

const VALID_SET = new Set<string>(VALID_VIEWS);

export function parseRoute(searchStr: string = typeof window !== "undefined" ? window.location.search : ""): AppRoute {
  const params = new URLSearchParams(searchStr);
  const rawView = params.get("view") ?? "dashboard";
  const view: ViewId = VALID_SET.has(rawView) ? (rawView as ViewId) : "dashboard";
  const subtab = params.get("subtab") ?? undefined;
  const status = params.get("status") ?? undefined;
  const search = params.get("q") ?? undefined;
  return { view, subtab, status, search };
}

export function buildUrl(route: AppRoute): string {
  const params = new URLSearchParams();
  if (route.view !== "dashboard") params.set("view", route.view);
  if (route.subtab) params.set("subtab", route.subtab);
  if (route.status) params.set("status", route.status);
  if (route.search) params.set("q", route.search);
  const qs = params.toString();
  return qs ? `/?${qs}` : "/";
}

export function pushRoute(route: AppRoute, replace = false): void {
  if (typeof window === "undefined") return;
  const target = buildUrl(route);
  const current = window.location.pathname + window.location.search;
  if (target === current) return;
  if (replace) {
    window.history.replaceState(route, "", target);
  } else {
    window.history.pushState(route, "", target);
  }
}

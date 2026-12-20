import { Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { apiFetch, formatInr } from "../lib/api.js";

export interface CommandItem {
  id: string;
  label: string;
  group: string;
  meta?: string;
  action: () => void;
}

interface SearchHit {
  id: string;
  externalId: string;
  reference: string;
  amountPaise: string;
  status: string;
}

export function CommandPalette({
  open,
  onClose,
  items,
  onNavigateSearch,
}: {
  open: boolean;
  onClose: () => void;
  items: CommandItem[];
  onNavigateSearch?: (tab: "subledger", subtab: "invoices" | "payments", q: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const [remoteHits, setRemoteHits] = useState<CommandItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchFailed, setSearchFailed] = useState(false);

  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setActiveIdx(0);
      setRemoteHits([]);
      setSearching(false);
    }
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !open) return;
    dialog.showModal();
    return () => dialog.close();
  }, [open]);

  // Debounced live tenant-scoped financial search across invoices & payments
  useEffect(() => {
    const q = query.trim();
    setSearchFailed(false);
    if (!open || q.length < 2 || !onNavigateSearch) {
      setRemoteHits([]);
      setSearching(false);
      return;
    }
    const ctrl = new AbortController();
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const qs = encodeURIComponent(q);
        const [invRes, payRes] = await Promise.all([
          apiFetch<{ items: SearchHit[] }>(`invoices?limit=4&search=${qs}`, { signal: ctrl.signal }),
          apiFetch<{ items: SearchHit[] }>(`payments?limit=4&search=${qs}`, { signal: ctrl.signal }),
        ]);
        if (ctrl.signal.aborted) return;
        const hits: CommandItem[] = [
          ...invRes.items.map((inv) => ({
            id: `inv-${inv.id}`,
            label: `${inv.externalId} · Ref ${inv.reference}`,
            group: "Invoice",
            meta: `${formatInr(inv.amountPaise)} · ${inv.status}`,
            action: () => onNavigateSearch("subledger", "invoices", inv.externalId),
          })),
          ...payRes.items.map((pay) => ({
            id: `pay-${pay.id}`,
            label: `${pay.externalId} · Ref ${pay.reference}`,
            group: "Payment",
            meta: `${formatInr(pay.amountPaise)} · ${pay.status}`,
            action: () => onNavigateSearch("subledger", "payments", pay.externalId),
          })),
        ];
        setRemoteHits(hits);
      } catch {
        if (!ctrl.signal.aborted) {
          setRemoteHits([]);
          setSearchFailed(true);
        }
      } finally {
        if (!ctrl.signal.aborted) setSearching(false);
      }
    }, 180);

    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [query, open, onNavigateSearch]);

  useEffect(() => {
    dialogRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [activeIdx, query, open, remoteHits.length]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const localMatches = items.filter((item) =>
      `${item.group} ${item.label}`.toLowerCase().includes(q),
    );
    return [...localMatches, ...remoteHits];
  }, [items, remoteHits, query]);

  if (!open) return null;

  const clampedIdx = filtered.length === 0 ? 0 : Math.min(activeIdx, filtered.length - 1);

  return (
    <dialog
      ref={dialogRef}
      className="modal-backdrop command-dialog"
      onCancel={onClose}
      aria-modal="true"
      aria-label="Command palette"
      onClick={onClose}
    >
      <div className="cmd-palette" onClick={(e) => e.stopPropagation()}>
        <div className="cmd-input-row">
          <Search size={16} aria-hidden="true" style={{ color: "var(--text-subtle)" }} />
          <input
            aria-label="Search commands"
            role="combobox"
            aria-expanded="true"
            aria-controls="commands"
            aria-activedescendant={filtered.length ? `command-${clampedIdx}` : undefined}
            placeholder="Search invoices, payments or pages…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setRemoteHits([]);
              setActiveIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" && filtered.length > 0) {
                e.preventDefault();
                setActiveIdx((i) => (i + 1) % filtered.length);
              }
              if (e.key === "ArrowUp" && filtered.length > 0) {
                e.preventDefault();
                setActiveIdx((i) => (i - 1 + filtered.length) % filtered.length);
              }
              if (e.key === "Enter" && filtered[clampedIdx]) {
                filtered[clampedIdx].action();
                onClose();
              }
            }}
          />
          {searching && <span style={{ fontSize: 11, color: "var(--text-subtle)" }}>Searching…</span>}
          <button className="btn-ghost-icon" aria-label="Close search" onClick={onClose}><X size={18}/></button>
        </div>
        <div className="cmd-list" id="commands" role="listbox" aria-label="Commands">
          {filtered.length === 0 ? (
            <div className="empty-state">
              {searching ? "Searching workspace records…" : searchFailed
                ? "Could not search workspace records. Try again."
                : "No matching views, actions, or references."}
            </div>
          ) : (
            filtered.map((item, idx) => (
              <button
                key={item.id}
                id={`command-${idx}`}
                role="option"
                tabIndex={-1}
                aria-selected={idx === clampedIdx}
                className={`cmd-item ${idx === clampedIdx ? "selected" : ""}`}
                onMouseMove={() => setActiveIdx(idx)}
                onClick={() => {
                  item.action();
                  onClose();
                }}
              >
                <span className="cmd-item-left">
                  <span className="cmd-group">{item.group}</span>
                  <span>{item.label}</span>
                </span>
                {item.meta && <span className="cmd-meta">{item.meta}</span>}
              </button>
            ))
          )}
        </div>
      </div>
    </dialog>
  );
}

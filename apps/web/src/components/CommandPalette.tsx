import { useDebouncedValue } from "../lib/useDebouncedValue.js";
import { useApiQuery } from "../lib/useApiQuery.js";
import { Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatInr } from "../lib/api.js";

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
  const search = useDebouncedValue(query.trim(), 180);
  const enabled = open && search.length >= 2 && search === query.trim() && !!onNavigateSearch;
  const params = "?limit=4&search=" + encodeURIComponent(search);
  const options = { enabled, staleTime: 0, gcTime: 0, retry: false };
  const invoices = useApiQuery<{ items: SearchHit[] }>(["invoices", "palette", search], "invoices" + params, options);
  const payments = useApiQuery<{ items: SearchHit[] }>(["payments", "palette", search], "payments" + params, options);
  const searching = !!onNavigateSearch && query.trim().length >= 2 && (!enabled || invoices.isFetching || payments.isFetching);
  const searchFailed = enabled && (invoices.isError || payments.isError);

  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setActiveIdx(0);
    }
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !open) return;
    dialog.showModal();
    return () => dialog.close();
  }, [open]);

  // Debounced live tenant-scoped financial search across invoices & payments
  const remoteHits = useMemo(() => {
    if (!enabled || !invoices.data || !payments.data || searchFailed || !onNavigateSearch) return [];
    const results = [
      ["invoices", "Invoice", invoices.data.items],
      ["payments", "Payment", payments.data.items],
    ] as const;
    return results.flatMap(([tab, group, hits]) => hits.map(hit => ({
      id: tab + "-" + hit.id,
      label: hit.externalId + " · Ref " + hit.reference,
      group,
      meta: formatInr(hit.amountPaise) + " · " + hit.status,
      action: () => onNavigateSearch("subledger", tab, hit.externalId),
    })));
  }, [enabled, invoices.data, payments.data, searchFailed, onNavigateSearch]);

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

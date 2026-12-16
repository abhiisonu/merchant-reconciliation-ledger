import { Search } from "lucide-react";
import { useEffect, useState, useRef } from "react";

export interface CommandItem {
  id: string;
  label: string;
  group: string;
  action: () => void;
}

export function CommandPalette({
  open,
  onClose,
  items,
}: {
  open: boolean;
  onClose: () => void;
  items: CommandItem[];
}) {
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setActiveIdx(0);
    }
  }, [open]);

  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !open) return;
    dialog.showModal();
    return () => dialog.close();
  }, [open]);

  useEffect(() => {
    dialogRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [activeIdx, query, open]);

  if (!open) return null;

  const filtered = items.filter((item) =>
    `${item.group} ${item.label}`.toLowerCase().includes(query.toLowerCase()),
  );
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
          <Search size={16} aria-hidden="true" />
          <input
            aria-label="Search commands"
            role="combobox"
            aria-expanded="true"
            aria-controls="commands"
            aria-activedescendant={filtered.length ? `command-${clampedIdx}` : undefined}
            placeholder="Jump to view or run action…"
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
          <kbd>ESC</kbd>
        </div>
        <div className="cmd-list" id="commands" role="listbox" aria-label="Commands">
          {filtered.length === 0 ? (
            <div className="empty-state">No matching commands</div>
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
                <span className="cmd-group">{item.group}</span>
                <span>{item.label}</span>
              </button>
            ))
          )}
        </div>
      </div>
    </dialog>
  );
}

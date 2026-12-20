import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";

export interface ColumnDef<T> {
  key: string;
  header: string;
  align?: "left" | "right";
  width?: string;
  sortValue?: (row: T) => string | number | bigint;
  render: (row: T) => ReactNode;
}

function readRowHeight(): number {
  if (typeof document === "undefined") return 44;
  return document.documentElement.dataset.density === "compact" ? 36 : 44;
}

function compareValues(a: string | number | bigint, b: string | number | bigint): number {
  if (typeof a === "bigint" && typeof b === "bigint") {
    return a < b ? -1 : a > b ? 1 : 0;
  }
  if (typeof a === "number" && typeof b === "number") {
    return a - b;
  }
  return String(a).localeCompare(String(b), undefined, { numeric: true });
}

export function VirtualTable<T>({
  data,
  columns,
  getRowKey,
  emptyMessage = "No records found.",
  loading = false,
  errorMessage,
  onRetry,
  ariaLabel = "Financial records",
  maxHeight = 460,
}: {
  data: T[];
  columns: ColumnDef<T>[];
  getRowKey?: (row: T, index: number) => string | number;
  emptyMessage?: string;
  loading?: boolean;
  errorMessage?: string;
  onRetry?: () => void;
  ariaLabel?: string;
  maxHeight?: number;
}) {
  const [narrow, setNarrow] = useState(() => matchMedia("(max-width: 760px)").matches);
  const [visible, setVisible] = useState(10);
  useEffect(() => {
    const query = matchMedia("(max-width: 760px)");
    const sync = () => setNarrow(query.matches);
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);
  const parentRef = useRef<HTMLDivElement>(null);
  const [sortState, setSortState] = useState<{ key: string; dir: "asc" | "desc" } | null>(null);
  const [rowHeight, setRowHeight] = useState<number>(readRowHeight);

  useEffect(() => {
    const obs = new MutationObserver(() => setRowHeight(readRowHeight()));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-density"] });
    return () => obs.disconnect();
  }, []);

  const sortedData = useMemo(() => {
    if (!sortState) return data;
    const col = columns.find((c) => c.key === sortState.key);
    if (!col?.sortValue) return data;
    const getVal = col.sortValue;
    const factor = sortState.dir === "asc" ? 1 : -1;
    return [...data].sort((a, b) => compareValues(getVal(a), getVal(b)) * factor);
  }, [data, columns, sortState]);

  const rowVirtualizer = useVirtualizer({
    enabled: !narrow,
    count: sortedData.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => rowHeight,
    overscan: 10,
  });

  useEffect(() => { rowVirtualizer.measure(); }, [rowHeight, rowVirtualizer, narrow]);
  useEffect(() => { setVisible(10); }, [sortState]);
  useEffect(() => {
    setVisible((prev) => (sortedData.length > 0 && prev > sortedData.length ? Math.max(10, sortedData.length) : prev));
  }, [sortedData.length]);

  if (errorMessage) {
    return (
      <div className="empty-state" role="alert">
        <span>{errorMessage}</span>
        {onRetry && (
          <button type="button" className="btn btn-sm" onClick={onRetry}>
            Retry
          </button>
        )}
      </div>
    );
  }

  if (loading) {
    return (
      <div className="vtable-wrap" role="status" aria-busy="true" aria-label="Loading records">
        <div style={{ padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
          {[0, 1, 2, 3].map((n) => (
            <div key={n} className="skeleton" style={{ width: `${92 - n * 8}%`, height: 18 }} />
          ))}
        </div>
      </div>
    );
  }

  if (sortedData.length === 0) {
    return <div className="empty-state">{emptyMessage}</div>;
  }

  if (narrow) {
    const total = sortedData.length;
    const sortable = columns.filter(c => c.sortValue);
    return (
      <section className="record-list" aria-label="Records">
        <div className="row-between">
          {sortable.length > 0 && (
            <select className="select" aria-label="Sort records"
              value={sortState ? sortState.key + ":" + sortState.dir : ""}
              onChange={e => {
                const [key, direction] = e.target.value.split(":");
                setSortState(key ? {key, dir: direction === "desc" ? "desc" : "asc"} : null);
              }}>
              <option value="">Default order</option>
              {sortable.map(col => (
                <optgroup key={col.key} label={col.header}>
                  <option value={col.key + ":asc"}>{col.header} ↑</option>
                  <option value={col.key + ":desc"}>{col.header} ↓</option>
                </optgroup>
              ))}
            </select>
          )}
          <span aria-live="polite">{Math.min(visible,total)} of {total}</span>
        </div>
        {sortedData.slice(0,visible).map((row,i) => (
          <dl className="card" key={getRowKey?.(row,i) ?? i}>
            {columns.map(col => (
              <div key={col.key}>
                <dt>{col.header}</dt>
                <dd>{col.render(row)}</dd>
              </div>
            ))}
          </dl>
        ))}
        {visible < total && <button className="btn" onClick={() => setVisible(v => v + 10)}>Show more records</button>}
      </section>
    );
  }

  const widths = columns.map((c) => c.width ?? "minmax(120px, 1fr)");
  const gridTemplate = widths.join(" ");
  const minimums = widths.map((width) => width.match(/[1-9]\d*px/)?.[0] ?? "120px");
  const tableStyle = {
    maxHeight,
    "--table-width": `calc(28px + ${minimums.join(" + ")})`,
  } as CSSProperties;

  const toggleSort = (key: string) => {
    setSortState((prev) => {
      if (!prev || prev.key !== key) return { key, dir: "asc" };
      if (prev.dir === "asc") return { key, dir: "desc" };
      return null;
    });
  };

  return (
    <div className="vtable-wrap" tabIndex={0} ref={parentRef} role="table" aria-label={ariaLabel} aria-rowcount={sortedData.length + 1} style={tableStyle}>
      <div className="vtable-header" role="row" aria-rowindex={1} style={{ gridTemplateColumns: gridTemplate }}>
        {columns.map((col) => {
          const active = sortState?.key === col.key;
          const sortDir = active ? sortState.dir : undefined;
          return (
            <div
              key={col.key}
              role="columnheader"
              aria-sort={sortDir === "asc" ? "ascending" : sortDir === "desc" ? "descending" : undefined}
              className={`vtable-th ${col.align === "right" ? "num" : ""}`}
            >
              {col.sortValue ? (
                <button
                  type="button"
                  className="vtable-sort-btn"
                  onClick={() => toggleSort(col.key)}
                >
                  <span>{col.header}</span>
                  {sortDir === "asc" ? (
                    <ArrowUp size={12} aria-hidden="true" />
                  ) : sortDir === "desc" ? (
                    <ArrowDown size={12} aria-hidden="true" />
                  ) : (
                    <ArrowUpDown size={11} style={{ opacity: 0.45 }} aria-hidden="true" />
                  )}
                </button>
              ) : (
                col.header
              )}
            </div>
          );
        })}
      </div>
      <div className="vtable-body" role="rowgroup">
        <div
          style={{
            height: `${rowVirtualizer.getTotalSize()}px`,
            position: "relative",
            width: "100%",
          }}
        >
          {rowVirtualizer.getVirtualItems().map((vRow) => {
            const row = sortedData[vRow.index]!;
            const rowKey = getRowKey ? getRowKey(row, vRow.index) : vRow.index;
            return (
              <div
                key={rowKey}
                className="vtable-row"
                role="row"
                aria-rowindex={vRow.index + 2}
                style={{
                  gridTemplateColumns: gridTemplate,
                  height: `${vRow.size}px`,
                  transform: `translateY(${vRow.start}px)`,
                }}
              >
                {columns.map((col) => (
                  <div
                    key={col.key}
                    role="cell"
                    className={`vtable-td ${col.align === "right" ? "num" : ""}`}
                  >
                    {col.render(row)}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

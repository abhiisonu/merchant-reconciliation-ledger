import { useVirtualizer } from "@tanstack/react-virtual";
import { useRef, type CSSProperties, type ReactNode } from "react";

export interface ColumnDef<T> {
  key: string;
  header: string;
  align?: "left" | "right";
  width?: string;
  render: (row: T) => ReactNode;
}

export function VirtualTable<T>({
  data,
  columns,
  emptyMessage = "No records found.",
  maxHeight = 460,
}: {
  data: T[];
  columns: ColumnDef<T>[];
  emptyMessage?: string;
  maxHeight?: number;
}) {
  const parentRef = useRef<HTMLDivElement>(null);
  const rowVirtualizer = useVirtualizer({
    count: data.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 44,
    overscan: 10,
  });

  if (data.length === 0) {
    return <div className="empty-state">{emptyMessage}</div>;
  }

  const widths = columns.map((c) => c.width ?? "minmax(120px, 1fr)");
  const gridTemplate = widths.join(" ");
  // Keep the sticky header and virtual rows on the same horizontal scroll surface.
  const minimums = widths.map((width) => width.match(/\d+px/)?.[0] ?? "120px");
  const tableStyle = {
    maxHeight,
    "--table-width": `calc(32px + ${minimums.join(" + ")})`,
  } as CSSProperties;

  return (
    <div className="vtable-wrap" ref={parentRef} role="table" aria-rowcount={data.length + 1} style={tableStyle}>
      <div className="vtable-header" role="row" aria-rowindex={1} style={{ gridTemplateColumns: gridTemplate }}>
        {columns.map((col) => (
          <div
            key={col.key}
            role="columnheader"
            className={`vtable-th ${col.align === "right" ? "num" : ""}`}
          >
            {col.header}
          </div>
        ))}
      </div>
      <div
        className="vtable-body"
        role="rowgroup"
      >
        <div
          style={{
            height: `${rowVirtualizer.getTotalSize()}px`,
            position: "relative",
            width: "100%",
          }}
        >
          {rowVirtualizer.getVirtualItems().map((vRow) => {
            const row = data[vRow.index]!;
            return (
              <div
                key={vRow.index}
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

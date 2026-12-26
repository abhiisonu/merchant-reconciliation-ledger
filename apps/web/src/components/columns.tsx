import { formatInr } from "../lib/api.js";
import { CopyValue } from "./CopyButton.js";
import type { ColumnDef } from "./VirtualTable.js";

type Field<K extends string> = Record<K, string>;

export function textColumn<K extends string>(field: K, header: string, width: string, sortable = true): ColumnDef<Field<K>> {
  return {
    key: field, header, width,
    sortValue: sortable ? row => row[field] : undefined,
    render: row => <span className="mono">{row[field]}</span>,
  };
}

export function amountColumn<K extends string>(
  field: K, header: string, width: string, options: { sortable?: boolean; hideZero?: boolean } = {},
): ColumnDef<Field<K>> {
  return {
    key: field, header, width, align: "right",
    sortValue: options.sortable === false ? undefined : row => BigInt(row[field]),
    render: row => <span className="mono">
      {options.hideZero && row[field] === "0" ? "—" : formatInr(row[field])}
    </span>,
  };
}

export function copyColumn<K extends string>(field: K, header: string, width: string, label: string): ColumnDef<Field<K>> {
  return {
    key: field, header, width,
    sortValue: row => row[field],
    render: row => <CopyValue value={row[field]} label={label} />,
  };
}

export function badgeColumn<K extends string>(field: K, header: string, width: string): ColumnDef<Field<K>> {
  return {
    key: field, header, width,
    sortValue: row => row[field],
    render: row => <span className="badge badge-neutral">{row[field]}</span>,
  };
}

type Props<T extends string> = {
  label: string;
  value: T;
  options: readonly T[];
  onChange: (value: T) => void;
  names?: Partial<Record<T, string>>;
};

export function TabList<T extends string>({ label, value, options, onChange, names }: Props<T>) {
  return (
    <div className="segmented-control" role="tablist" aria-label={label}>
      {options.map(id => (
        <button key={id} role="tab" aria-selected={id === value}
          className={id === value ? "segmented-btn active" : "segmented-btn"}
          onClick={() => onChange(id)}>
          {names?.[id] ?? id.charAt(0).toUpperCase() + id.slice(1)}
        </button>
      ))}
    </div>
  );
}

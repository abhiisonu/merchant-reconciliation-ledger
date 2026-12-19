import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";

export function CopyValue({
  value,
  display,
  label = "Copy value",
}: {
  value: string;
  display?: string;
  label?: string;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    };
  }, []);

  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 1400);
    } catch {
      // Clipboard API unavailable in non-secure / restricted context
    }
  };

  return (
    <button
      type="button"
      className="copy-pill"
      onClick={(e) => {
        e.stopPropagation();
        void onCopy();
      }}
      title={`${label}: ${value}`}
      aria-label={`${label}: ${value}`}
    >
      <span>{display ?? value}</span>
      {copied ? (
        <Check size={12} style={{ color: "var(--success)", flexShrink: 0 }} aria-hidden="true" />
      ) : (
        <Copy size={11} style={{ color: "var(--text-subtle)", flexShrink: 0 }} aria-hidden="true" />
      )}
    </button>
  );
}

import { useState } from "react";
import { useApiQuery } from "../lib/useApiQuery.js";

type Page<T> = { items: T[]; nextCursor: string | null; hasMore: boolean };

export function useCursorPage<T>(key: string, path: string, search: string, enabled = true) {
  const [stack, setStack] = useState<string[]>([]);
  const cursor = stack.at(-1) ?? null;
  const params = new URLSearchParams({ limit: "50" });
  if (search.trim()) params.set("search", search.trim());
  if (cursor) params.set("cursor", cursor);
  const query = useApiQuery<Page<T>>([key, search, cursor], path + "?" + params, { enabled });
  const next = query.data?.hasMore ? query.data.nextCursor : null;
  return {
    query,
    page: stack.length + 1,
    reset: () => setStack([]),
    previous: stack.length ? () => setStack(s => s.slice(0, -1)) : undefined,
    next: next ? () => setStack(s => [...s, next]) : undefined,
  };
}

export function CursorButtons({ previous, next }: { previous?: () => void; next?: () => void }) {
  return (
    <>
      <button className="btn btn-sm" disabled={!previous} onClick={previous}>Prev Page</button>
      <button className="btn btn-sm" disabled={!next} onClick={next}>Next Page</button>
    </>
  );
}

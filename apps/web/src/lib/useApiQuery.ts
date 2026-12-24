import { useQuery, type QueryKey, type UseQueryOptions } from "@tanstack/react-query";
import { apiFetch } from "./api.js";

type Options<T, Selected> = Omit<UseQueryOptions<T, Error, Selected, QueryKey>, "queryKey" | "queryFn">;

/** Keep API queries cancellable on navigation while preserving their cache keys. */
export function useApiQuery<T, Selected = T>(
  queryKey: QueryKey,
  path: string,
  options?: Options<T, Selected>,
) {
  return useQuery({
    ...options,
    queryKey,
    queryFn: ({ signal }) => apiFetch<T>(path, { signal }),
  });
}

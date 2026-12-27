import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "./api.js";
import { invalidateKeys, ledgerKeys } from "./queryKeys.js";

type Action = { path: string; body?: unknown };
type Notify = (message: string, error?: boolean) => void;

export function useGatewayAction(onNotify: Notify, keys: string[], success: string) {
  const qc = useQueryClient();
  const mutation = useMutation({
    mutationFn: ({ path, body }: Action) => apiFetch(path, { method: "POST", body }),
    onSuccess: async (_, { path }) => {
      const postsJournal = path.endsWith("/post") || path.endsWith("/review") || path.endsWith("/loss");
      const affected = postsJournal ? ledgerKeys : ["dashboard"];
      await invalidateKeys(qc, [...keys, ...affected]);
      onNotify(success);
    },
    onError: error => {
      // A failed checkout request can still leave a recoverable link.
      if (keys.includes("razorpay-links")) void invalidateKeys(qc, ["razorpay-links"]);
      onNotify(error.message, true);
    },
  });

  function post(path: string, body?: unknown, onSuccess?: (data: unknown) => void) {
    mutation.mutate({ path, body }, { onSuccess });
  }

  return { post, pending: mutation.isPending };
}

import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "../../lib/api.js";
import type { Page } from "./documentUtils.js";

interface Job {
  jobId: string;
  status: "queued" | "running" | "completed" | "dead_letter";
  result?: { words?: Page["words"]; pages?: Page[] } | null;
}

function lines(words: Page["words"]) {
  return words.map((word, index) => {
    const previous = words[index - 1];
    const separator = !previous ? "" : previous.line === word.line ? " " : "\n";
    return separator + word.text;
  }).join("");
}

export function ArchiveRecognition({ digest, enabled }: { digest: string; enabled: boolean }) {
  const client = useQueryClient();
  const key = ["archive-ocr", digest];
  // Keep only the job identifier between modal visits. Discard extracted content on close.
  const { data: jobId } = useQuery<string>({
    queryKey: key,
    queryFn: skipToken,
  });
  const queue = useMutation({
    mutationFn: () => apiFetch<Job>("documents/recognize-async", { body: { digest, lang: "eng" } }),
    onSuccess: (job) => {
      client.setQueryData(key, job.jobId);
      void client.invalidateQueries({ queryKey: ["jobs"] });
    },
  });
  const poll = useQuery({
    queryKey: [...key, jobId],
    enabled: enabled && !!jobId,
    queryFn: ({ signal }) => apiFetch<Job>(`documents/recognize-async/${jobId}`, { signal }),
    gcTime: 0,
    retry: false,
    refetchInterval: ({ state }) =>
      state.error || state.data?.status === "completed" || state.data?.status === "dead_letter"
        ? false : 4000,
  });

  if (!enabled) return <button className="btn btn-sm" disabled>Text extraction unavailable</button>;
  if (!jobId) return (
    <>
      <button className="btn btn-sm" disabled={queue.isPending} onClick={() => queue.mutate()}>
        {queue.isPending ? "Queuing…" : "Extract text"}
      </button>
      {queue.isError && <p role="alert">{queue.error.message}</p>}
    </>
  );
  if (poll.isError) return (
    <div role="alert">
      {poll.error.message}{" "}
      <button className="btn btn-sm" disabled={poll.isFetching} onClick={() => void poll.refetch()}>
        Check again
      </button>
    </div>
  );
  if (poll.data?.status === "dead_letter") return (
    <p role="alert">Extraction failed. Retry this job from Background jobs.</p>
  );
  if (poll.data?.status !== "completed") return (
    <p role="status">{poll.data?.status === "running" ? "Extracting text…" : "Waiting for text extraction…"}</p>
  );

  const result = poll.data.result;
  const pages = result?.pages ?? [{ page: 1, words: result?.words ?? [] }];
  return (
    <section aria-label="Extracted text" style={{ width: "100%", minWidth: 0 }}>
      <strong>Extracted text</strong>
      <p>Check the text against the original before using it. No entries have been posted.</p>
      <div style={{ maxHeight: "32vh", overflow: "auto", whiteSpace: "pre-wrap" }} tabIndex={0}>
        {pages.map(({ page, words }) => (
          <div key={page}>
            {pages.length > 1 && <strong>Page {page}</strong>}
            <p>{lines(words) || "No readable text on this page."}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

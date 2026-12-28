import { ApiRequestError } from "../api";
import { parseApiError } from "../types";
import { type Extracted, parseExtracted } from "./api";

// Import by link: the server queues a job, the page asks for it until it ends.
const BASE = "/api/v1/reader/imports";
const POLL_MS = 1_000;
const LIMIT_MS = 60_000;
// Polls in a row that may fail: a release restarts the server for a moment.
const TOLERATED_FAILURES = 10;

function cancelled(): DOMException {
  return new DOMException("The import was cancelled", "AbortError");
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(cancelled());
      return;
    }
    const stop = () => {
      window.clearTimeout(timer);
      reject(cancelled());
    };
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal.addEventListener("abort", stop, { once: true });
  });
}

async function request(
  path: string,
  init: RequestInit,
): Promise<Record<string, unknown> | null> {
  const response = await fetch(path, { credentials: "same-origin", ...init });
  // The status is asked again in a second: nginx's limit is not a failed import.
  if (response.status === 429 && init.method === undefined) return null;
  const body: unknown = await response.json().catch((caught: unknown) => {
    if (init.signal?.aborted || response.ok) throw caught;
    return null;
  });
  if (!response.ok) throw new ApiRequestError(response.status, parseApiError(body));
  if (body === null || typeof body !== "object") throw new Error("Invalid reader response");
  return body as Record<string, unknown>;
}

function isPassing(error: unknown): boolean {
  if (error instanceof TypeError) return true; // The network.
  return error instanceof ApiRequestError && [502, 503, 504].includes(error.status);
}

async function follow(url: string, signal: AbortSignal): Promise<Extracted> {
  const created = await request(BASE, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
    signal,
  });
  if (typeof created?.id !== "string") throw new Error("Invalid reader response");
  const status = `${BASE}/${encodeURIComponent(created.id)}`;
  let failures = 0;
  for (;;) {
    await pause(POLL_MS, signal);
    let job: Record<string, unknown> | null;
    try {
      job = await request(status, { signal });
      failures = 0;
    } catch (caught) {
      failures += 1;
      if (!isPassing(caught) || failures > TOLERATED_FAILURES) throw caught;
      continue;
    }
    if (job === null || job.status === "queued" || job.status === "running") continue;
    if (job.status === "done") return parseExtracted(job.article);
    // 422 stands for "this link did not work"; the code decides the message.
    throw new ApiRequestError(422, parseApiError(job));
  }
}

/**
 * `signal` stops the waiting; the job on the server ends by itself.
 * After a minute the wait is given up with `import_timeout`.
 */
export async function importByUrl(url: string, signal: AbortSignal): Promise<Extracted> {
  const limit = new AbortController();
  let timedOut = false;
  const stop = () => limit.abort();
  signal.addEventListener("abort", stop, { once: true });
  const timer = window.setTimeout(() => {
    timedOut = true;
    limit.abort();
  }, LIMIT_MS);
  try {
    if (signal.aborted) throw cancelled();
    return await follow(url, limit.signal);
  } catch (caught) {
    if (!timedOut) throw caught;
    throw new ApiRequestError(504, { code: "import_timeout", message: "Import timed out" });
  } finally {
    window.clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}

import { type APIRequestContext, expect } from "@playwright/test";

declare const process: { env: Record<string, string | undefined> };

export const ORIGIN = `http://127.0.0.1:${process.env.E2E_FRONTEND_PORT ?? "5173"}`;
export const PASSWORD = "correct horse 123";

export const uniqueName = (label: string) =>
  `e2e_${Date.now()}_${Math.random().toString(36).slice(2, 6)}_${label}`.slice(0, 32);

/**
 * A throwaway username account made through the API: the interface has no such sign-up.
 * The server still wants a finished placement run, so the helper answers it here.
 * The session cookie stays in the request's context: `page.request` leaves the page signed in.
 */
export async function createAccount(
  request: APIRequestContext,
  username: string,
  { origin = ORIGIN, password = PASSWORD } = {},
): Promise<void> {
  const headers: Record<string, string> = { Origin: origin };
  const session = await request.post("/api/v1/browser-session", { headers, data: {} });
  headers["X-CSRF-Token"] = (await session.json()).csrf_token;
  const started = await request.post("/api/v1/onboarding", { headers, data: {} });
  expect(started.ok(), await started.text()).toBe(true);
  let run = await started.json();
  while (run.status === "active") {
    const data = { step_id: run.step.id, mode: "all_known", word_ids: [], content_version: run.bundle_version };
    run = await (await request.post(`/api/v1/onboarding/${run.id}/answers`, { headers, data })).json();
  }
  const registered = await request.post("/api/v1/auth/register", {
    headers,
    data: { username, password, run_id: run.id },
  });
  expect(registered.status(), await registered.text()).toBe(201);
}

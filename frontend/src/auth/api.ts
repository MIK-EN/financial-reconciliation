import { ApiRequestError } from "../api";
import { type AccountContext, parseAccountContext, parseApiError } from "../types";

export interface CodeSent {
  expires_in: number;
  resend_after: number;
}

async function post(path: string, csrfToken: string | null, body: object): Promise<unknown> {
  const response = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      ...(csrfToken === null ? {} : { "X-CSRF-Token": csrfToken }),
    },
    body: JSON.stringify(body),
  });
  const value: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new ApiRequestError(response.status, parseApiError(value));
  return value;
}

function codeSent(value: unknown): CodeSent {
  const data = value as Partial<CodeSent> | null;
  if (typeof data?.expires_in !== "number" || typeof data.resend_after !== "number") {
    throw new Error("code response is invalid");
  }
  return { expires_in: data.expires_in, resend_after: data.resend_after };
}

export async function startRegistration(
  csrfToken: string,
  request: { email: string; password: string; run_id: string | null },
): Promise<CodeSent> {
  return codeSent(await post("/api/v1/auth/register/start", csrfToken, request));
}

export async function resendCode(csrfToken: string): Promise<CodeSent> {
  return codeSent(await post("/api/v1/auth/register/resend", csrfToken, {}));
}

export async function confirmRegistration(
  csrfToken: string,
  code: string,
): Promise<AccountContext> {
  return parseAccountContext(await post("/api/v1/auth/register/confirm", csrfToken, { code }));
}

export async function forgotPassword(email: string): Promise<void> {
  await post("/api/v1/auth/password/forgot", null, { email });
}

/** The token travels in this body only, never in a URL. */
export async function resetPassword(token: string, password: string): Promise<void> {
  await post("/api/v1/auth/password/reset", null, { token, password });
}

export async function startAddingEmail(csrfToken: string, email: string): Promise<CodeSent> {
  return codeSent(await post("/api/v1/account/email/start", csrfToken, { email }));
}

export async function confirmAddingEmail(csrfToken: string, code: string): Promise<string> {
  const value = (await post("/api/v1/account/email/confirm", csrfToken, { code })) as {
    email?: unknown;
  } | null;
  if (typeof value?.email !== "string") throw new Error("email response is invalid");
  return value.email;
}

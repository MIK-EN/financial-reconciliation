import {
  type AccountContext,
  type ApiErrorBody,
  type BrowserContext,
  type BrowserSession,
  type TelegramNonce,
  parseAccountContext,
  parseApiError,
  parseBrowserContext,
  parseBrowserSession,
  parseTelegramNonce,
} from "./types";

type Decoder<T> = (value: unknown) => T;

export class ApiRequestError extends Error {
  readonly status: number;
  readonly body: ApiErrorBody | null;

  constructor(status: number, body: ApiErrorBody | null) {
    super(body?.message ?? "Request failed");
    this.name = "ApiRequestError";
    this.status = status;
    this.body = body;
  }
}

function mutationHeaders(csrfToken?: string): HeadersInit {
  return {
    "Content-Type": "application/json",
    ...(csrfToken === undefined ? {} : { "X-CSRF-Token": csrfToken }),
  };
}

async function requestJson<T>(
  path: string,
  decoder: Decoder<T>,
  init?: RequestInit,
): Promise<T> {
  const response = await fetch(path, { credentials: "same-origin", ...init });
  const value: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiRequestError(response.status, parseApiError(value));
  }
  return decoder(value);
}

async function requestEmpty(path: string, init: RequestInit): Promise<void> {
  const response = await fetch(path, { credentials: "same-origin", ...init });
  if (!response.ok) {
    const value: unknown = await response.json().catch(() => null);
    throw new ApiRequestError(response.status, parseApiError(value));
  }
}

export function createBrowserSession(csrfToken?: string): Promise<BrowserSession> {
  return requestJson("/api/v1/browser-session", parseBrowserSession, {
    method: "POST",
    headers: mutationHeaders(csrfToken),
    body: "{}",
  });
}

export function getContext(): Promise<BrowserContext> {
  return requestJson("/api/v1/context", parseBrowserContext);
}

export function login(
  csrfToken: string,
  credentials: { username: string; password: string },
): Promise<AccountContext> {
  return requestJson("/api/v1/auth/login", parseAccountContext, {
    method: "POST",
    headers: mutationHeaders(csrfToken),
    body: JSON.stringify({ identifier: credentials.username, password: credentials.password }),
  });
}

export function getTelegramNonce(csrfToken: string): Promise<TelegramNonce> {
  return requestJson("/api/v1/auth/telegram/nonce", parseTelegramNonce, {
    method: "POST",
    headers: mutationHeaders(csrfToken),
    body: "{}",
  });
}

export function signInWithTelegram(
  csrfToken: string,
  idToken: string,
): Promise<AccountContext> {
  return requestJson("/api/v1/auth/telegram", parseAccountContext, {
    method: "POST",
    headers: mutationHeaders(csrfToken),
    // The interface has no placement results to carry over.
    body: JSON.stringify({ id_token: idToken, run_id: null }),
  });
}

export function logout(csrfToken?: string): Promise<void> {
  return requestEmpty("/api/v1/auth/logout", {
    method: "POST",
    headers: mutationHeaders(csrfToken),
    body: "{}",
  });
}

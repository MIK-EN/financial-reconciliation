export interface AccountContext {
  user_id: string;
  /** null for accounts created through Telegram, which have no password login. */
  username: string | null;
  email: string | null;
  csrf_token: string;
  expires_at: string;
}

export interface BrowserContext {
  anonymous_session_id: string | null;
  csrf_token: string | null;
  account: AccountContext | null;
  email_auth_enabled: boolean;
  pending_registration: PendingRegistration | null;
}

export interface PendingRegistration {
  resend_after: number;
}

export interface BrowserSession {
  session_id: string;
  session_type: string;
  csrf_token: string;
  expires_at: string;
}

export interface ApiErrorBody {
  code: string;
  message: string;
  request_id?: string;
  retry_after?: number;
}

type JsonObject = Record<string, unknown>;

function object(value: unknown, label: string): JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${label} is not an object`);
  }
  return value as JsonObject;
}

function string(value: unknown, label: string): string {
  if (typeof value !== "string") {
    throw new Error(`${label} is not a string`);
  }
  return value;
}

function number(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new Error(`${label} is not an integer`);
  }
  return value;
}

function nullableString(value: unknown, label: string): string | null {
  return value === null ? null : string(value, label);
}

function parseAccount(value: unknown): AccountContext {
  const data = object(value, "account");
  return {
    user_id: string(data.user_id, "account.user_id"),
    username: nullableString(data.username, "account.username"),
    email: nullableString(data.email ?? null, "account.email"),
    csrf_token: string(data.csrf_token, "account.csrf_token"),
    expires_at: string(data.expires_at, "account.expires_at"),
  };
}

export interface TelegramNonce {
  nonce: string;
  client_id: string;
}

export function parseTelegramNonce(value: unknown): TelegramNonce {
  const data = object(value, "telegram nonce");
  return {
    nonce: string(data.nonce, "telegramNonce.nonce"),
    client_id: string(data.client_id, "telegramNonce.client_id"),
  };
}

export function parseAccountContext(value: unknown): AccountContext {
  return parseAccount(value);
}

export function parseBrowserContext(value: unknown): BrowserContext {
  const data = object(value, "context");
  return {
    anonymous_session_id: nullableString(
      data.anonymous_session_id,
      "context.anonymous_session_id",
    ),
    csrf_token: nullableString(data.csrf_token, "context.csrf_token"),
    account: data.account === null ? null : parseAccount(data.account),
    email_auth_enabled: data.email_auth_enabled === true,
    pending_registration: parsePending(data.pending_registration),
  };
}

function parsePending(value: unknown): PendingRegistration | null {
  if (value === null || value === undefined) return null;
  const data = object(value, "pending registration");
  return { resend_after: number(data.resend_after, "pending_registration.resend_after") };
}

export function parseBrowserSession(value: unknown): BrowserSession {
  const data = object(value, "browser session");
  return {
    session_id: string(data.session_id, "browser_session.session_id"),
    session_type: string(data.session_type, "browser_session.session_type"),
    csrf_token: string(data.csrf_token, "browser_session.csrf_token"),
    expires_at: string(data.expires_at, "browser_session.expires_at"),
  };
}

export function parseApiError(value: unknown): ApiErrorBody | null {
  try {
    const data = object(value, "api error");
    return {
      code: string(data.code, "api error.code"),
      message: string(data.message, "api error.message"),
      ...(typeof data.request_id === "string" ? { request_id: data.request_id } : {}),
      ...(typeof data.retry_after === "number" ? { retry_after: data.retry_after } : {}),
    };
  } catch {
    return null;
  }
}

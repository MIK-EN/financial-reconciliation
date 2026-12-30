import { defineConfig, devices } from "@playwright/test";

// Playwright runs this file in Node; avoid adding @types/node just for the CI flag.
declare const process: { env: Record<string, string | undefined> };

// Override the ports when a dev server already holds the default ones.
const FRONTEND = process.env.E2E_FRONTEND_PORT ?? "5173";
const BACKEND = process.env.E2E_BACKEND_PORT ?? "8000";
// A second pair of servers runs with email sign-up on and the letter sender.
const EMAIL_FRONTEND = process.env.E2E_EMAIL_FRONTEND_PORT ?? "5273";
const EMAIL_BACKEND = process.env.E2E_EMAIL_BACKEND_PORT ?? "8100";
// A third pair runs the site as it is shipped: the legacy features hidden.
const MENTOR_FRONTEND = process.env.E2E_MENTOR_FRONTEND_PORT ?? "5373";
const MENTOR_BACKEND = process.env.E2E_MENTOR_BACKEND_PORT ?? "8200";

const DATABASE =
  "if [ -f ./.env ]; then set -a; . ./.env; set +a; fi; " +
  ': "${TEST_DATABASE_URL:?TEST_DATABASE_URL must point to a *_test database}"; ' +
  'case "$TEST_DATABASE_URL" in *_test) ;; ' +
  '*) echo "Refusing to run E2E: TEST_DATABASE_URL must end with _test" >&2; exit 1;; esac; ' +
  'export DATABASE_URL="$TEST_DATABASE_URL"; ' +
  'export REDIS_URL="${TEST_REDIS_URL:-redis://127.0.0.1:6379/15}"; ' +
  // E2E replaces Telegram itself; a real client id from .env must not leak in.
  "unset TELEGRAM_CLIENT_ID; ";

// The real Celery worker; only the download is replaced: the SSRF protection
// refuses any page a test could serve locally.
const WORKER =
  "uv run --locked celery -A tests.integration.celery_worker_app worker --concurrency=1 " +
  "--queues=imports --loglevel=WARNING & ";

const backend = (port: string, origin: string) =>
  `export EXPECTED_ORIGIN="${origin}"; ` +
  "exec uv run --locked uvicorn english_for_developers.app:create_app --factory " +
  `--host 127.0.0.1 --port ${port}`;

// Local throwaway values; letters go to the Mailpit trap.
const EMAIL_ENV =
  "export EMAIL_AUTH_ENABLED=true SMTP_HOST=127.0.0.1 SMTP_PORT=1025 SMTP_TLS=none " +
  "SMTP_USER= SMTP_PASSWORD= MAIL_FROM=no-reply@localhost.test MAIL_DAILY_CAP=100000 " +
  `PUBLIC_BASE_URL=http://127.0.0.1:${EMAIL_FRONTEND} ` +
  "AUTH_PEPPER=local-development-only-pepper-not-a-secret " +
  "OUTBOX_KEY=bG9jYWwtZGV2ZWxvcG1lbnQtb25seS1vdXRib3gtayE=; " +
  // The test database outlives a run, and one client gets 20 letters a day.
  'uv run --locked python -c "from os import environ; from sqlalchemy import create_engine, text; ' +
  "create_engine(environ['DATABASE_URL'], isolation_level='AUTOCOMMIT')" +
  ".connect().execute(text('DELETE FROM auth_throttle'))\"; " +
  "uv run --locked python -m english_for_developers.cli mail run & ";

const frontend = (port: string, apiPort: string, legacy = true) => ({
  // Vite refuses a second dev server of one project without the flag.
  command: `npm run dev -- --host 127.0.0.1 --port ${port} --bypass-lock`,
  url: `http://127.0.0.1:${port}`,
  // Set in both cases: a value in the caller's shell must not decide what is tested.
  env: { API_URL: `http://127.0.0.1:${apiPort}`, VITE_LEGACY_FEATURES: String(legacy) },
  reuseExistingServer: false,
  timeout: 30_000,
});

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: `http://127.0.0.1:${FRONTEND}`,
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: [
    {
      command:
        DATABASE +
        "export EMAIL_AUTH_ENABLED=false; " +
        WORKER +
        backend(BACKEND, `http://127.0.0.1:${FRONTEND}`),
      cwd: "..",
      url: `http://127.0.0.1:${BACKEND}/openapi.json`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    frontend(FRONTEND, BACKEND),
    {
      command:
        DATABASE + EMAIL_ENV + backend(EMAIL_BACKEND, `http://127.0.0.1:${EMAIL_FRONTEND}`),
      cwd: "..",
      url: `http://127.0.0.1:${EMAIL_BACKEND}/openapi.json`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    frontend(EMAIL_FRONTEND, EMAIL_BACKEND, false),
    {
      command:
        DATABASE +
        "export EMAIL_AUTH_ENABLED=false; " +
        backend(MENTOR_BACKEND, `http://127.0.0.1:${MENTOR_FRONTEND}`),
      cwd: "..",
      url: `http://127.0.0.1:${MENTOR_BACKEND}/openapi.json`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    frontend(MENTOR_FRONTEND, MENTOR_BACKEND, false),
  ],
});

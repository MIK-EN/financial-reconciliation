#!/usr/bin/env bash
# Поднимает сайт локально: PostgreSQL -> миграции -> контент -> backend -> frontend.
# Запуск:  ./dev.sh        Остановка: Ctrl+C
# Сайт:    http://127.0.0.1:5173
set -euo pipefail

cd "$(dirname "$0")"

BACKEND_PORT=8000
FRONTEND_URL="http://127.0.0.1:5173"

[ -f .env ] || { echo "→ .env не найден, копирую из .env.example"; cp .env.example .env; }
set -a; . ./.env; set +a

echo "→ PostgreSQL, Redis и ловушка писем (docker compose)"
docker info >/dev/null 2>&1 || { echo "Docker не запущен. Откройте Docker Desktop и повторите."; exit 1; }
docker compose up -d --wait postgres redis mailpit
echo "→ Письма: http://127.0.0.1:8025"

# Локальная почта: значения из .env важнее этих.
export SMTP_HOST="${SMTP_HOST:-127.0.0.1}" SMTP_PORT="${SMTP_PORT:-1025}" SMTP_TLS="${SMTP_TLS:-none}"
export MAIL_FROM="${MAIL_FROM:-no-reply@localhost.test}" MAIL_DAILY_CAP="${MAIL_DAILY_CAP:-200}"
export PUBLIC_BASE_URL="${PUBLIC_BASE_URL:-http://127.0.0.1:5173}"
export EMAIL_AUTH_ENABLED="${EMAIL_AUTH_ENABLED:-true}"
# Только для локальной разработки: на сервере значения свои, по умолчанию их нет.
export AUTH_PEPPER="${AUTH_PEPPER:-local-development-only-pepper-not-a-secret}"
export OUTBOX_KEY="${OUTBOX_KEY:-bG9jYWwtZGV2ZWxvcG1lbnQtb25seS1vdXRib3gtayE=}"

export REDIS_URL="${REDIS_URL:-redis://127.0.0.1:${REDIS_PORT:-6379}/0}"

echo "→ Зависимости"
uv sync --locked
[ -d frontend/node_modules ] || (cd frontend && npm ci)

echo "→ Миграции и контент"
uv run --locked alembic upgrade head
uv run --locked python -m english_for_developers.cli content import content/onboarding-v1.json --activate --threshold-percent 20
uv run --locked python -m english_for_developers.cli trainer import content/trainer-v1.json --activate
uv run --locked python -m english_for_developers.cli dictionary import content/dictionary

for port in "$BACKEND_PORT" 5173; do
  if lsof -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "Порт $port уже занят. Остановите старый сервер (lsof -iTCP:$port -sTCP:LISTEN) и повторите."
    exit 1
  fi
done

echo "→ Backend на :$BACKEND_PORT"
EXPECTED_ORIGIN="http://127.0.0.1:5173" \
  uv run --locked uvicorn english_for_developers.app:create_app --factory \
  --host 127.0.0.1 --port "$BACKEND_PORT" &
BACKEND_PID=$!

echo "→ Отправитель писем"
uv run --locked python -m english_for_developers.cli mail run &
MAILER_PID=$!

echo "→ Worker импорта статей"
uv run --locked celery -A english_for_developers.jobs.app worker --concurrency=1 --queues=imports \
  --loglevel=WARNING &
WORKER_PID=$!
trap 'kill "$BACKEND_PID" "$MAILER_PID" "$WORKER_PID" 2>/dev/null || true' EXIT INT TERM

echo "→ Frontend: $FRONTEND_URL"
cd frontend
npm run dev -- --host 127.0.0.1 --port 5173 --open

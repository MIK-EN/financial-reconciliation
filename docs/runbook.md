# Runbook: эксплуатация

Эксплуатация «Английский для разработчиков»: локальный production-подобный стек (прокси на `127.0.0.1:${HTTP_PORT:-8080}`, без TLS) и публичный выпуск на одном VPS с Caddy и Let's Encrypt. Production — `engfordevelopers.ru`, выпуск автоматический (раздел «Автоматический выпуск»). Что открыто и какие ограничения — `STATUS.md`.

Команды выполняются из корня репозитория и используют `.env.production`. Чтобы не повторять длинную команду, определите функцию (в zsh не переменную: она не разбивается на слова; после нового входа определите заново):

```bash
dc() { docker compose --env-file .env.production -f deploy/compose.production.yaml "$@"; }
```

На VPS добавляется второй файл — `-f deploy/compose.vps.yaml` (Caddy), см. раздел VPS.

## Состав стека

- `Dockerfile`: стадии `frontend-build` (Vite), `proxy` (`nginx:1.28-alpine`), `backend` (`python:3.13-slim`, uid `10001`, один worker uvicorn, `--no-access-log --proxy-headers`).
- `deploy/compose.production.yaml`: проект `english-for-developers-prod`; `postgres` (`postgres:17`, том `postgres_data`), `redis` (`redis:8-alpine`, пароль, порт не публикуется, том `redis_data`, в бэкап не входит; `maxmemory 64mb`, `noeviction`, AOF), `backend`, `worker` (образ backend, Celery: импорт статей по ссылке, один за раз, `mem_limit 350m`, healthcheck по файлу heartbeat; логи `dc logs worker`), `mailer` (образ backend, `cli mail run`), `proxy`; one-shot `migrate`, `import-content`, `cleanup` в профиле `release` (`up` их не запускает).
- `deploy/nginx.conf`: proxy, статика, лимиты (импорт по ссылке: POST — общая зона с `extract`, 30/мин; статус — 120/мин на IP), формат логов; `deploy/trusted-proxies.conf`: доверенные upstream (по умолчанию пусто).
- `scripts/backup.sh`, `scripts/restore.sh`: копия и восстановление в новую БД; `scripts/vps-job.sh` (backup/cleanup/mail-check по cron), `scripts/vps-deploy.sh` (выпуск).

## Переменные окружения

Шаблон — `.env.example`; реальный файл git-ignored. Обязательные: `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD` (только URL-safe символы, hex: пароль попадает в `DATABASE_URL`), `EXPECTED_ORIGIN` (origin браузера, локально `http://localhost:<HTTP_PORT>`), `REDIS_PASSWORD` (тоже hex, `openssl rand -hex 32`; попадает в `REDIS_URL`; добавить в `.env.production` **до** выпуска, иначе он откатится). Необязательные: `HTTP_PORT`; `TELEGRAM_CLIENT_ID` (пусто — вход через Telegram выключен: `404 telegram_disabled`, кнопка скрыта); на VPS ещё `DOMAIN`, `DEPLOY_HEALTH_URL`, `BACKUP_DIR`. Проверка: `dc config -q`.

## Вход по почте

Выключен, пока `EMAIL_AUTH_ENABLED` не равен `true`: новые регистрации, ссылки сброса и привязка почты отвечают `404 email_auth_disabled`, уже выданные коды и ссылки работают, существующие email-аккаунты входят.

Паузы после неверных паролей лежат в Redis (ключи `login:*`, 24 ч); пока Redis не отвечает, вход по паролю отвечает `503 login_unavailable` (вход через Telegram работает). Без `AUTH_PEPPER` пауз нет и Redis входу не нужен.

**Переменные** (`.env.production`; значения с пробелами — в кавычках, файл читает shell): `EMAIL_AUTH_ENABLED`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_TLS` (`starttls`|`ssl`), `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM` (`'English for Developers <no-reply@example.ru>'`), `MAIL_DAILY_CAP`, `PUBLIC_BASE_URL` (`https://<DOMAIN>`), `AUTH_PEPPER` (`openssl rand -hex 32`), `OUTBOX_KEY` (`openssl rand -base64 32 | tr '+/' '-_'`). `AUTH_PEPPER` и `OUTBOX_KEY` в бэкап БД не попадают: храните их отдельно.

**На VPS** команды ниже выполняйте с образами выпуска, иначе compose возьмёт локальные `:local`:

```bash
export BACKEND_IMAGE=ghcr.io/mik-en/efd-backend:$(cat .deployed-sha) PROXY_IMAGE=ghcr.io/mik-en/efd-proxy:$(cat .deployed-sha)
```

Здесь `dc` — VPS-вариант с двумя compose-файлами (раздел «Публичное размещение на VPS»), не локальный; `export` повторяйте перед каждой операцией: после выпуска SHA меняется. Новые значения из `.env.production` подхватывает только `dc up -d`, не `dc restart`.

**Только первый выпуск с `mailer`:** если он откатился, выпуск выполнял ещё старый `vps-deploy.sh`, и `mailer` остаётся работать. Уберите его: `export` образов, затем `dc up -d --remove-orphans`.

**Порядок включения:** миграция `0009` → выпуск с флагом `false` → DNS → настройки почты (`dc up -d mailer`) → `EMAIL_AUTH_ENABLED=true`, `dc up -d backend mailer`.

**DNS** у домена отправителя (значения даёт провайдер): SPF (`TXT`, `v=spf1 include:<провайдер> -all`), DKIM (`TXT` `<selector>._domainkey`), DMARC (`TXT` `_dmarc`, начать с `v=DMARC1; p=none; rua=mailto:<ящик>`, после проверки отчётов — `quarantine`).

**Откат:** `EMAIL_AUTH_ENABLED=false`, `dc up -d backend mailer`. Ключи и SMTP из env не удалять: ими досылается очередь и проверяются выданные коды. Откат **кода** на версию без входа по почте после появления email-аккаунтов не поддерживается (они не смогут войти), миграцию не откатывать — только исправление вперёд.

**Копия секретов.** Копия `AUTH_PEPPER` — у владельца вне сервера (связка ключей, запись `efd-auth-pepper`).

**Ротация.** `AUTH_PEPPER`: сменить и пересоздать (`dc up -d backend mailer`); недействительными становятся выданные коды и счётчики лимитов, пароли и сессии не затрагиваются. `OUTBOX_KEY`: выключить флаг, дождаться пустой очереди (`mail-check`: `queued=0`), сменить ключ, `dc up -d backend mailer`, вернуть флаг; письма со старым ключом не расшифруются и умрут после повторов.

**Очередь.** `scripts/vps-job.sh mail-check` (cron каждые 5 минут, лог `efd-jobs.log`) печатает `mail ok|ALERT: queued= oldest= dead= signup= reset=` и выходит с кодом 1, если письмо ждёт дольше 5 минут, за сутки есть `dead` или дневной лимит израсходован больше чем на 80%. Уведомление куда-либо не настроено (канал не выбран) — смотрите лог. Состояние самого процесса `mail-check` не проверяет: смотрите `dc ps mailer`.

- **Письма не доходят:** `dc ps mailer` (healthy), `dc logs mailer | grep mail\.` — `mail.disabled` значит нет SMTP-настроек; `mail.retry … code=535` — пароль, `code=550`/`554` — отказ получателя или отправителя (SPF/DKIM/DMARC, репутация); без ошибок, но не приходит — спам-папка и панель провайдера.
- **Очередь растёт:** mailer остановлен или unhealthy (`dc restart mailer`), провайдер отвечает медленно или отказывает (коды в логе). Просроченные письма отменяются сами, повторная отправка безопасна (возможен дубликат).
- **Дневной лимит исчерпан:** регистрация отвечает `503 mail_unavailable`, `forgot` — 202 без письма. Счётчики раздельные: 80% регистрации, 20% сбросу. Убедитесь по `security_events`, что это не атака, затем поднимите `MAIL_DAILY_CAP` в пределах тарифа и выполните `dc up -d backend mailer`.

**События и метрики.** Логи backend: `auth.register.started|confirmed|failed`, `auth.login.failed|delayed`, `auth.reset.requested|completed`, `auth.email.started|confirmed|failed`; mailer: `mail.sent|retry|dead|expired`. Без адресов, IP, кодов и токенов. Для разбора «что было с аккаунтом» — таблица `security_events` (90 дней):

```bash
dc exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -f -' <<'SQL'
SELECT date_trunc('hour', created_at) AS hour, kind, count(*) FROM security_events
WHERE created_at > now() - interval '7 days' GROUP BY 1, 2 ORDER BY 1, 2;
SQL
```

## Вход через Telegram

Настройка бота: @BotFather → бот → **Login Widget** → **Switch to OpenID Connect Login**.

- **Redirect URIs**: `https://<DOMAIN>/`, `https://<DOMAIN>/account`, `https://<DOMAIN>/onboarding` (со слешем: библиотека передаёт адрес текущей страницы). Локально — то же для `http://127.0.0.1:5173`.
- **Trusted Origins**: `https://<DOMAIN>` и при необходимости `http://127.0.0.1:5173`.
- **Signing Algorithm**: `RS256`.
- **Client ID** → `TELEGRAM_CLIENT_ID`; Client Secret не нужен и в проект не записывается.

Backend скачивает ключи `https://oauth.telegram.org/.well-known/jwks.json` (кеш в процессе, таймаут 5 с): нужен исходящий HTTPS. Проверка с хоста (ожидается `200`):

```bash
curl -s -o /dev/null -w "%{http_code} %{time_total}s\n" --max-time 15 https://oauth.telegram.org/.well-known/jwks.json
```

Без доступа вход отвечает `503 telegram_unavailable`, вход по паролю работает. CSP в `deploy/nginx.conf` разрешает `https://oauth.telegram.org`; `Cross-Origin-Opener-Policy: same-origin` добавлять нельзя — он рвёт связь со всплывающим окном. Лимиты: `/api/v1/auth/telegram` — зона `auth_zone`, `/nonce` — `start_zone`.

### Ключи Telegram для VPS без доступа к oauth.telegram.org

Задача GitHub Actions **Refresh Telegram signing keys** скачивает JWKS каждый час и после выкладки и передаёт по SSH командой `refresh-telegram-keys`; файл `deploy/telegram-keys/jwks.json` обновляется атомарно, backend читает его из каталога только для чтения. Через 6 часов без обновления backend снова идёт на официальный endpoint; в памяти ключи живут до минуты. Немедленно — запустить задачу вручную на `main` и проверить время файла на VPS. Если недоступны оба источника, вход через Telegram невозможен.

### Диагностика `503 telegram_unavailable`

Успешный запрос с хоста не доказывает доступ из контейнера. Команды не выводят env, токены и содержимое JWKS. Логи backend:

```bash
backend_id=$(docker ps -q --filter label=com.docker.compose.project=english-for-developers-prod --filter label=com.docker.compose.service=backend)
test -n "$backend_id" || { echo 'Backend не запущен'; exit 1; }
docker inspect --format 'image={{.Config.Image}} id={{.Image}}' "$backend_id"
docker logs --since 15m --timestamps "$backend_id" 2>&1 | grep -E 'telegram_jwks_unavailable|telegram_unavailable'
```

Перед 503 пишется WARNING вида `telegram_jwks_unavailable error_type=PyJWKClientConnectionError cause_type=URLError reason_type=gaierror http_status=-`: только типы исключений и статус, без текста ошибки и traceback (там могут быть адреса прокси с паролями). Проверка TLS, DNS и того же клиента PyJWT внутри backend:

```bash
docker exec -i "$backend_id" python - <<'PY'
import os, socket, ssl, time
from urllib.error import HTTPError, URLError
from jwt import PyJWKClient, PyJWKClientConnectionError
from english_for_developers.accounts.telegram import TELEGRAM_JWKS_URL

paths = ssl.get_default_verify_paths()
print("ca_file_available", bool(paths.cafile), "ca_directory_available", bool(paths.capath))
for name in ("https_proxy", "HTTPS_PROXY", "http_proxy", "HTTP_PROXY", "no_proxy", "NO_PROXY", "SSL_CERT_FILE", "SSL_CERT_DIR"):
    print(name, "set" if os.environ.get(name) else "unset")
try:
    print("dns ok, addresses", len(socket.getaddrinfo("oauth.telegram.org", 443, type=socket.SOCK_STREAM)))
except OSError as exc:
    print("dns", type(exc).__name__)
for timeout in (5, 15):
    started = time.monotonic()
    try:
        data = PyJWKClient(TELEGRAM_JWKS_URL, timeout=timeout).fetch_data()
        print("jwks ok, keys", len(data["keys"]), "timeout", timeout)
    except PyJWKClientConnectionError as exc:
        cause = exc.__cause__
        reason = cause.reason if isinstance(cause, URLError) else cause
        print("jwks", type(exc).__name__, "cause", type(cause).__name__, "reason", type(reason).__name__,
              "http_status", cause.code if isinstance(cause, HTTPError) else "-")
    except Exception as exc:
        print("jwks unexpected", type(exc).__name__)
    print("elapsed_seconds", round(time.monotonic() - started, 2))
PY
```

| Результат | Что проверять |
| --- | --- |
| `gaierror` | DNS контейнера и Docker daemon; сравнить с хостом |
| `SSLCertVerificationError` | CA bundle запущенного образа, системное время, сертификат HTTPS-прокси; проверку TLS не отключать |
| `TimeoutError`, `ConnectionRefusedError`, другой `OSError` | исходящий TCP/443, маршрутизация, firewall VPS/Docker, прокси |
| `HTTPError` 403/407/429/5xx | отказ Telegram или прокси, авторизация прокси, лимиты, временный сбой |
| 5 с — `TimeoutError`, 15 с — успех | медленная сеть (DNS может занять дольше таймаута); повторить замер |
| оба успешны | доступ исправен; сопоставить время сбоя, логи и версию образа, повторить вход с новым nonce |
| `unexpected` | передать тип исключения разработчику |

Нулевой `ca_certificates_loaded` сам по себе не доказывает отсутствие CA. PyJWT использует `urllib` и proxy env, но production Compose переменные прокси не передаёт: если VPS нужен прокси, владелец настраивает передачу backend и `NO_PROXY` для внутренних адресов. Учётные данные в отчёт не включать; приложить UTC-время попытки, строку WARNING, вывод команд и версию образа. Сеть, TLS и таймаут без этих данных не менять.

## Роль учителя

Роль выдаётся только командой на сервере; на сайте выбрать её нельзя. Берите код из кабинета пользователя: ученик видит «Ваш код ученика» и кнопку «Скопировать» и присылает код (для входа через Telegram это единственный способ: у такого аккаунта нет ни логина, ни почты). После выдачи роли пользователь обновляет страницу: вместо кода появляется раздел «Ученики».

Учителю кабинет код не показывает: войдите под этим аккаунтом и откройте `https://<DOMAIN>/api/v1/account/profile`, поле `student_code`.

```bash
dc exec -T backend python -m english_for_developers.cli users teacher grant --code ABCD2345 --name 'Имя учителя'
dc exec -T backend python -m english_for_developers.cli users teacher revoke --code ABCD2345
```

Вместо `--code` подходят `--username <логин>` и `--email <адрес>`. `--name` — имя, которое видят ученики; без него остаётся прежнее. Успех: `role=teacher user_id=<uuid>`; `error: User was not found` и код выхода 2 — такого аккаунта нет. Вход через Telegram и по почте — два разных аккаунта. На VPS `dc` — вариант с двумя compose-файлами и `export` образов из раздела «Вход по почте».

## Порядок релиза (вручную)

Одинаков для первого запуска и каждого релиза. Перед миграцией снимите свежую копию: откат схемы — восстановлением, а не `alembic downgrade`.

```bash
dc build
dc up -d postgres
dc run --rm migrate
dc run --rm import-content
dc up -d
```

- `migrate` выполняет `alembic upgrade head`. Если он упал, не запускайте и не перезапускайте `backend` и `proxy`: прежние контейнеры работают на старой схеме; исправьте причину или восстановите БД.
- `import-content` выполняет `content import content/onboarding-v1.json --activate --threshold-percent 20`: первый запуск печатает `stored onboarding-v1 and activated`, повторный — `unchanged onboarding-v1`.
- Миграции не выполняются из команды старта backend. Backend не масштабируется (один worker); миграции и импорт запускаются явно и не параллельно.
- Проверка контента без БД: `docker run --rm english-for-developers-backend:local python -m english_for_developers.cli content validate content/onboarding-v1.json` → `valid onboarding-v1 sha256:...`.

## Готовность, остановка, логи

`dc ps`: `postgres`, `backend` (healthcheck `/openapi.json`), `proxy` (`/nginx-health`), `mailer` (свежий heartbeat) должны быть `healthy`. Остановка — `dc down`; он сохраняет том `postgres_data`. **Никогда `down -v` в production** — удаляет базу. Backend можно перезапускать: nginx резолвит адрес в рантайме. Пока backend остановлен, `/api/*` отдаёт `502` от nginx с HTML, статика — `200`.

Логи: backend пишет строку на запрос — `<time> request request_id=<hex> method=<M> route=<template|unmatched> status=<n> duration_ms=<n> error_code=<code|->`; nginx — `<iso time> <method> <status> <request_time> rid=<request id>`. URL, IP, cookie, user agent, пароли и токены в логах нет (проверялось grep по синтетическим секретам). Особенности: healthcheck backend добавляет строку каждые 10 с; error log nginx на уровне `warn` пишет адрес клиента при срабатывании лимита.

## Лимиты запросов

Лимиты nginx — на клиентский IP, только POST:

- `POST /api/v1/auth/login` и `/auth/register` (и Telegram) — общая зона `5/min` + burst `5`: первые 6 проходят, затем `429` с `Retry-After: 60` и JSON `{"code":"rate_limited",...}`;
- `POST /auth/register/start|resend`, `/auth/password/forgot`, `/account/email/start|confirm` — отдельная зона `5/min` + burst `5`; `/auth/register/confirm` и `/auth/password/reset` — в общей зоне со входом;
- `POST /api/v1/browser-session` и `/onboarding` — `10/min` + burst `5`;
- `POST /api/v1/account/teacher/students` (добавить ученика по коду) — своя зона `10/min` + burst `5`;
- `POST /api/v1/reader/extract` и `/reader/imports` — общая зона `30/min` + burst `10`;
- `GET /api/v1/reader/imports/{id}` — `120/min` + burst `30`;
- ответы, claim, выбор сложности и остальные GET не лимитируются; тело больше 16 KiB — `413` `request_too_large`, кроме `POST /api/v1/reader/extract` и `/reader/documents`: там предел 256 KiB (в nginx и в приложении).

Результат `POST /reader/extract` обрезается до 120 КБ (`TRUNCATE_BYTES` в `reader/text.py`): клиент отправляет этот текст в `POST /reader/documents` как JSON, где `\n` и `"` занимают 2 байта, и он обязан уложиться в 256 КБ тела; управляющие символы вырезаются при нормализации. Поднимая порог, пересчитайте запас.

Импорт по ссылке: `POST /reader/imports` ставит задачу (в очереди не больше 5, иначе `503 import_busy`; без Redis — `503 import_unavailable`), `GET /reader/imports/{id}` отдаёт статус; выполняет контейнер `worker` по одной задаче. Ограничения: порты 80/443, до 3 редиректов, тело до 2 МБ, не больше 100 000 `<` и 100 000 `=` (иначе `too_large`), 10 с на запрос и 15 с на скачивание, 30 с на задачу, не больше 2 запусков. Статус и результат живут 5 мин. Память worker: в простое около 65 МБ, на тяжёлой странице в пределах лимитов замер давал пик 220 МБ при `mem_limit 350m` (Docker на Mac; на VPS — `dc stats`). Задача осталась `queued` или `running` дольше 90 с — API показывает ошибку: смотрите `dc ps worker` и `dc logs worker`. Запрашивается `Accept-Encoding: identity`; сжатые ответы отклоняются по заголовку и по первым байтам тела (защита от gzip-бомбы). У `worker` `memswap_limit` равен `mem_limit`: тяжёлая страница убивается, а не уводит сервер в swap.

По умолчанию берётся TCP-адрес peer, подделанный `X-Forwarded-For` не доверяется. Чтобы доверять вышестоящему прокси, добавьте `set_real_ip_from <addr>;` в `deploy/trusted-proxies.conf` и пересоберите proxy. За Docker Desktop NAT все клиенты могут иметь один адрес. Cookie `__Host-` имеют `Secure`: реальная браузерная сессия требует HTTPS (для curl на localhost не мешает).

## Очистка сессий

```bash
dc run --rm cleanup
```

Печатает `cleanup completed: runs=… steps=… sessions=… pending=… resets=… throttle=… letters=… events=…`. Кроме того, удаляет истёкшие незавершённые регистрации и ссылки сброса, счётчики лимитов старше суток, отправленные и мёртвые письма старше 7 дней, события старше 90 дней. Удаляет невостребованные анонимные прохождения (с шагами) с `expires_at` старше 30 дней, затем браузерные сессии старше этого срока без ссылок; аккаунтные результаты, пользователей и контент не трогает; повтор безопасен. Запускать ежедневно (на VPS — cron, см. «Расписание»).

## Резервное копирование

`scripts/backup.sh` читает `PGUSER`, `PGDATABASE`, `BACKUP_DIR`, опционально `KEEP` (7) и `PG_EXEC` (префикс команд PostgreSQL):

```bash
PGUSER=english_dev PGDATABASE=english_for_developers BACKUP_DIR=/var/backups/english-for-developers PG_EXEC="docker exec -i english-for-developers-prod-postgres-1" ./scripts/backup.sh
```

Создаёт `<db>-<UTC timestamp>.dump` (custom-формат `pg_dump`), проверяет `pg_restore --list`, публикует атомарно с правами `600`, оставляет 7 новейших и печатает путь. Политика: ежедневная копия, 7 новейших; `BACKUP_DIR` — по возможности на другом диске или хосте. Всё записанное после последней копии при восстановлении теряется (до ~24 ч); RPO/RTO строже не обещаны. Копия не шифруется и содержит хеши паролей — защищайте её.

### Проверка восстановления

Повторяйте после каждого изменения схемы и не реже раза в месяц:

1. Восстановить копию в новую scratch-БД (`restore.sh` создаёт БД; отказывается от существующей, от имени исходной БД, зарезервированных и невалидных имён, ничего не перезаписывает):

```bash
PGUSER=english_dev PGDATABASE=english_for_developers PG_EXEC="docker exec -i english-for-developers-prod-postgres-1" ./scripts/restore.sh <путь-к-.dump> restore_check_<дата>
```

2. Сравнить с исходной БД число строк в таблицах, версию и хеш контента и ревизию alembic.
3. Запустить второй backend из того же образа в сети compose с `-e DATABASE_URL=<восстановленная БД> -e APP_ENV=production -e EXPECTED_ORIGIN=...`: вход проходит, неверный пароль — `401`, JSON сохранённого результата совпадает побайтово.
4. Удалить scratch-БД: `docker exec english-for-developers-prod-postgres-1 dropdb -U english_dev restore_check_<дата>`.

### Восстановление production (вручную)

Автоматического нет. Порядок: остановить `proxy`, `backend` и `mailer` → свежей копией через `restore.sh` восстановить в НОВОЕ имя БД → проверить по списку выше → указать новое имя в `POSTGRES_DB` → `dc up -d backend mailer`, затем `proxy` → старую БД хранить до подтверждения.

### Откат схемы и контента

`alembic downgrade` ревизии `0001` удаляет таблицы (потеря данных), поэтому откат плохого релиза — восстановление из копии; снимайте свежую копию непосредственно перед каждой миграцией. Новая версия контента не меняет сохранённые прохождения (контент неизменяем и версионируется). Откат кода после сбоя выпуска не откатывает схему, поэтому миграции делаются обратно совместимыми (expand/contract): предыдущий релиз кода должен работать на новой схеме — решение в `decisions.md`.

### Защита ветки main

Правила ruleset описаны как код в `deploy/github/ruleset-main.json`: PR обязателен (0 approve), обязательные checks `Python 3.13 quality`, `Browser E2E (Chromium)`, `Stack smoke (compose)`, `ci-lint`, запрещены force-push и удаление, обход — роль admin (владелец) только в режиме `pull_request`: прямой push и force-push в `main` блокируются для всех, включая владельца (агент работает под учётной записью владельца, поэтому режим `always` ничего бы не защищал); checks привязаны к GitHub Actions (`integration_id` 15368). Имена checks совпадают с `name:` jobs в `ci.yml`: переименовывать только вместе с ruleset, иначе merge встанет.

- Применить (настройка репозитория, только владелец): `gh api repos/MIK-EN/financial-reconciliation/rulesets --method POST --input deploy/github/ruleset-main.json`.
- Проверить: `gh api repos/MIK-EN/financial-reconciliation/rulesets` (ruleset в списке, `enforcement: active`); тестовый PR с красным check — кнопка merge заблокирована, `gh pr merge` отказывает. Прямой push в `main` не пробуйте: если правило не сработало, push запустит CI и Deploy; режим `pull_request` у bypass документирован GitHub. Первое применение можно сделать с `"enforcement": "evaluate"` и посмотреть Rule Insights.
- Откатить: `gh api repos/MIK-EN/financial-reconciliation/rulesets/<id> --method DELETE` (id — из списка выше).
- Авария: владелец сливает PR через обход в интерфейсе GitHub (`--admin`). Агент обходом не пользуется — это дисциплина, не техника: bypass выдан той же учётной записи.

## Публичное размещение на VPS

Один сервер: Caddy завершает TLS перед nginx. Команды рассчитаны на пользователя `deploy` и checkout `/opt/english-for-developers` (путь без пробелов обязателен для `scripts/vps-job.sh`). Бюджет и выбор хостинга — `decisions.md`. На VPS используйте оба compose-файла:

```bash
dc() { docker compose --env-file .env.production -f deploy/compose.production.yaml -f deploy/compose.vps.yaml "$@"; }
```

### Подготовка сервера

Ubuntu LTS; пользователь `deploy` (группы `sudo`, `docker`); вход только по SSH-ключам; ufw: 22, 80, 443; автообновления безопасности; Docker Engine и Compose plugin по официальной инструкции https://docs.docker.com/engine/install/ubuntu/ (команды не дублируем).

```bash
sudo adduser deploy && sudo usermod -aG sudo,docker deploy
sudo ufw allow 22 && sudo ufw allow 80 && sudo ufw allow 443 && sudo ufw enable
sudo apt update && sudo apt install tmux unattended-upgrades
tmux new -s upgrade        # обновлять внутри tmux: обрыв SSH уже прерывал обновление
sudo DEBIAN_FRONTEND=noninteractive apt upgrade -y
sudo dpkg-reconfigure -plow unattended-upgrades
```

Парольный вход отключается drop-in-файлом `00-hardening.conf` (sshd берёт первое найденное значение, имя должно сортироваться раньше `50-cloud-init.conf`). Перед этим убедитесь во втором терминале, что вход по ключу работает:

```bash
sudo tee /etc/ssh/sshd_config.d/00-hardening.conf >/dev/null <<'EOF'
PasswordAuthentication no
PermitRootLogin prohibit-password
EOF
sudo sshd -t && sudo systemctl reload ssh
```

Docker публикует порты через iptables в обход `ufw`: наружу открыты только 80 и 443 (и 22). PostgreSQL и backend не публикуются; nginx слушает `127.0.0.1:${HTTP_PORT:-8080}`.

### DNS, код и env

A-запись домена на IPv4 сервера должна существовать до первого запуска (Let's Encrypt проверяет через порт 80, нужен и 443). Checkout:

```bash
sudo mkdir -p /opt/english-for-developers && sudo chown deploy:deploy /opt/english-for-developers
sudo -u deploy git clone <git-url> /opt/english-for-developers
```

Если ветка не в remote — `git archive --format=tar.gz -o /tmp/efd.tar.gz HEAD`, `scp /tmp/efd.tar.gz deploy@<IP>:/tmp/`, на сервере `tar -xzf /tmp/efd.tar.gz -C /opt/english-for-developers`.

`.env.production` создаётся от `deploy` в каталоге checkout, пароль не печатается:

```bash
cd /opt/english-for-developers && umask 077
cat > .env.production <<EOF
POSTGRES_DB=english_for_developers
POSTGRES_USER=english_dev
POSTGRES_PASSWORD=$(openssl rand -hex 32)
REDIS_PASSWORD=$(openssl rand -hex 32)
DOMAIN=demo.example.com
EXPECTED_ORIGIN=https://demo.example.com
TELEGRAM_CLIENT_ID=
EOF
chmod 600 .env.production
```

`DOMAIN` обязателен для `compose.vps.yaml`; `EXPECTED_ORIGIN` = `https://<DOMAIN>`.

### Ручной выпуск (запасной вариант)

Порядок тот же, что в «Порядке релиза», но с VPS-функцией `dc`. Нюансы:

- На российском VPS слои с Docker Hub не скачиваются (CDN отвечает таймаутом), `dc build` на сервере может не работать — используйте образы из GHCR (ниже).
- После обновления кода: `dc build` (если Docker Hub доступен), затем `dc up -d --wait`. Изменили смонтированный файл (`deploy/Caddyfile`) — `dc restart caddy`: bind-mount файла держит старый inode.
- Если стек раньше работал без VPS-override, перед первым `up` с ним выполните `dc down` (не `-v`): override меняет подсеть сети `default` на `172.30.50.0/24`. На свежем сервере начинайте сразу с двух файлов.

### Автоматический выпуск

После успешного CI на push в `main` workflow `Deploy`:

1. Задание `build-images` собирает `backend` и `proxy` для коммита и публикует `ghcr.io/mik-en/efd-backend:<sha>` и `ghcr.io/mik-en/efd-proxy:<sha>`; сервер ничего не собирает.
2. По SSH запускается `scripts/vps-deploy.sh`: бэкап → fast-forward кода → `pull` → `migrate` → `import-content` → `up --wait`; при изменении `deploy/Caddyfile` перезапуск Caddy; дополнительная серверная проверка `DEPLOY_HEALTH_URL`, если задан (неудача — откат).
3. После SSH-шага `scripts/smoke.sh "$PRODUCTION_URL"` с runner GitHub (раздел «Проверка после выпуска и сигнал о сбое»).
4. При сбое кода (SSH-шаг красный) код возвращается к предыдущему коммиту и поднимаются образы предыдущего выпуска (их SHA — в `.deployed-sha`; при первом выпуске — локальные `:local`). Схема БД остаётся на версии момента сбоя: откат — из бэкапа («Откат схемы и контента»).
5. После успешного выпуска скрипт удаляет образы `efd-backend` и `efd-proxy` со старыми SHA, оставляя текущий и предыдущий (диск VPS 10 ГБ). Без известного предыдущего SHA не удаляется ничего; сбой очистки — только `warning` в логе, выпуск остаётся успешным.

Ручной запуск: Actions → Deploy → Run workflow → `main`.

**Настройка сервера.** Отдельный ключ на машине разработчика:

```bash
ssh-keygen -t ed25519 -f ~/.ssh/efd_deploy -N '' -C github-actions-deploy
```

В `/home/deploy/.ssh/authorized_keys` одной строкой (вместо `AAAA…` — открытый ключ из `efd_deploy.pub`); ключ может только запускать деплой, без shell и проброса портов:

```text
restrict,command="/opt/english-for-developers/scripts/vps-deploy.sh" ssh-ed25519 AAAA… github-actions-deploy
```

Один раз вручную `git pull` от `deploy` в checkout (чтобы появился `scripts/vps-deploy.sh`). Сервер должен получать код без пароля (публичный репозиторий по HTTPS или read-only ключ GitHub): проверьте `git fetch origin main`. В `.env.production` задайте `DEPLOY_HEALTH_URL=https://<домен>/` и `BACKUP_DIR=/home/deploy/backups/english-for-developers` (тот же, что у cron, иначе скрипт пишет в `/var/backups` без прав). **Не делайте `git pull` на сервере вручную перед выпуском:** если HEAD уже равен целевому коммиту, скрипт напишет `already at <sha>` и ничего не выкатит.

**Настройка GitHub.** Окружение `production` (Settings → Environments), секреты: `DEPLOY_HOST`, `DEPLOY_USER` (`deploy`), `DEPLOY_SSH_KEY` (закрытый ключ), `DEPLOY_KNOWN_HOSTS`, `DEPLOY_PORT` (если не 22). Известные хосты получайте и сверяйте:

```bash
ssh-keyscan -t ed25519 <host> > efd_known_hosts      # с -p <порт>, если нестандартный
ssh-keygen -lf efd_known_hosts                       # отпечаток локально
ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub     # на сервере; должен совпасть
```

После настройки удалите закрытый ключ с машины разработчика или храните в защищённом месте.

**Образы из GHCR.** После первой публикации сделайте пакеты `efd-backend` и `efd-proxy` публичными (GitHub → Packages → Package settings; секретов в образах нет), иначе серверу нужен `docker login ghcr.io` с токеном `read:packages`. Проверка: `docker pull ghcr.io/mik-en/efd-backend:<sha>`.

**Проверка после выпуска и сигнал о сбое.** `DEPLOY_HEALTH_URL` в `.env.production` — только дополнительная проверка на сервере (её провал откатывает выпуск). «Зелёным» Deploy делает публичная проверка: шаг `Smoke-test production` вызывает `scripts/smoke.sh "$PRODUCTION_URL"` (до 5 попыток с паузой 10 с): `/` — 200 и `id="root"`, `/api/v1/health` — 200 и `"status":"ok"`. Если SSH-шаг красный, smoke не запускается и код выхода SSH не маскируется. `PRODUCTION_URL` (например `https://<домен>`, не секрет) задаётся в Settings → Environments → production → Variables; без неё шаг красный с понятной ошибкой. Красный `Deploy` или `Refresh Telegram signing keys` на `main` открывает issue «`<workflow>` failed on `<sha>`» с меткой `ci-failure` (workflow `Notify failure`); повторный сбой того же workflow добавляет комментарий, следующий успех закрывает issue. В тексте — только SHA и ссылка на запуск. Локально smoke: `bash scripts/smoke.sh http://127.0.0.1:<порт>`.

**Коды завершения** (логи — в запуске `Deploy`):

| Код | Результат и действие |
| --- | --- |
| `0` | Выпуск завершён, проверьте сайт |
| `1` | Код откатился; устраните причину по логам; нужен откат схемы — восстановите БД из бэкапа |
| `2` | Не выполнено предварительное условие; исправьте по логам и повторите |
| `3` | Уже идёт другой выпуск; дождитесь и повторите |
| `4` | Выпуск и откат завершились ошибкой; восстановите рабочее состояние вручную на сервере |

Изменения `scripts/vps-deploy.sh` действуют со следующего выпуска (запускается копия, бывшая на сервере до fast-forward). Если скрипт на сервере сломан — обновите его вручную через `git pull`.

### Проверка после выпуска

```bash
dc logs caddy                                   # сертификат выпускается около минуты
curl -I https://<домен>/                        # HTTP/2 200, strict-transport-security: max-age=31536000
curl -I http://<домен>/                         # 308 на https://
```

Лимит логинов — восемь попыток с разными подделанными `X-Forwarded-For` (Caddy перезаписывает его реальным адресом):

```bash
for ip in 1.1.1.1 2.2.2.2 3.3.3.3 4.4.4.4 5.5.5.5 6.6.6.6 7.7.7.7 8.8.8.8; do curl -4 -s -o /dev/null -w '%{http_code}\n' -X POST https://<домен>/api/v1/auth/login -H "X-Forwarded-For: $ip" -H 'Origin: https://<домен>' -H 'Content-Type: application/json' -d '{"username":"rate_check","password":"wrong-password-123"}'; done
```

Ожидается: первые шесть ответов от backend (`403`: нет cookie и CSRF, для лимита код не важен), затем `429`; подделка заголовка лимит не обходит. Если на сервере медленный DNS (около 5 с на запрос), лимит 5/мин не сработает: запускайте с `--resolve <домен>:443:127.0.0.1` и после паузы около минуты. Дополнительно: `POST /api/v1/browser-session` отдаёт `201` с cookie `__Host-eds_session` (`HttpOnly; Secure; SameSite=lax`), `cache-control: no-store`, HSTS и CSP; `www` → apex (`301`).

### Расписание

Backup 03:15 и cleanup 03:45 (время сервера, на VPS — UTC): дамп снимается до удаления сессий; `mail-check` — каждые 5 минут. После изменения `efd.cron` переустановите его на сервере. Вариант с `/etc/cron.d` (файл `deploy/vps/efd.cron`, имя без точки, владелец root, права 644; замените `deploy` и путь checkout на реальные):

```bash
sudo install -m 644 deploy/vps/efd.cron /etc/cron.d/english-for-developers
sudo install -m 640 -o deploy -g adm /dev/null /var/log/efd-jobs.log
sudo mkdir -p /var/backups/english-for-developers && sudo chown deploy:deploy /var/backups/english-for-developers
```

Если у `deploy` нет `sudo` без пароля, то же расписание ставится в пользовательский crontab `deploy` (строки без поля пользователя; `BACKUP_DIR` и лог — в домашнем каталоге, например `/home/deploy/efd-jobs.log`). Перед включением выполните задачи вручную и убедитесь, что они печатают `backup ok: <путь>` и `cleanup completed: …`:

```bash
sudo -u deploy /opt/english-for-developers/scripts/vps-job.sh backup
sudo -u deploy /opt/english-for-developers/scripts/vps-job.sh cleanup
```

Для блокировки задач нужен `flock` (есть на Linux). После первого срабатывания посмотрите лог (`tail -n 50`).

### Копия вне сервера

Дамп лежит на том же диске, что и БД: при отказе диска пропадут база и все локальные копии. Забирайте дампы на свой компьютер (не автоматизировано, например раз в неделю):

```bash
rsync -avz --progress deploy@<IPv4-сервера>:/var/backups/english-for-developers/ ~/efd-backups/
```

У провайдера могут быть платные snapshot-копии (цену смотрите в консоли). Пока копия не вынесена с сервера, она не защищает от отказа диска.

### Ограничения

Посетители с VPN могут не открыть сайт: часть VPN режет трафик на небольшие диапазоны IP хостинга или необычные домены; на самом сервере Caddy отвечает любому Host. Причина не доказана, ограничение принято владельцем (`decisions.md`).

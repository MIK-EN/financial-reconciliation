# Research: Redis и фоновый импорт статей (2026-12-24)

## Вопрос
Что взять для (1) счётчиков входа и кэша словаря в Redis и (2) импорта по ссылке в async worker на VPS 1 vCPU / 1 ГБ + 1 ГБ swap / ~3 ГБ диска. Context7 в сессии ресёрчера был недоступен: факты из официальных страниц, PyPI и исходников. Версии из PyPI и Docker Hub — на дату документа.

## Факты: очереди задач

| | Релиз | Статус | asyncio | Доставка с Redis |
|---|---|---|---|---|
| Celery | [5.7.0, 2026-11-05](https://pypi.org/pypi/celery/5.7.0/json) | активен | `async def` в официальных доках не нашёл | ack до выполнения; `acks_late` и `reject_on_worker_lost` выключены, prefetch 4 ([конфиг](https://docs.celeryq.dev/en/stable/userguide/configuration.html)); visibility timeout 1 ч ([Redis](https://docs.celeryq.dev/en/stable/getting-started/backends-and-brokers/redis.html)) |
| Taskiq + taskiq-redis | [0.13.0, 2026-09-26](https://pypi.org/pypi/taskiq/json); [1.2.4](https://pypi.org/pypi/taskiq-redis/json) | классификатор Alpha | нативный | ack только у Stream-брокера, List и PubSub теряют задачу; по умолчанию ack [`when_saved`](https://taskiq-python.github.io/guide/cli.html); зависшие забирает XAUTOCLAIM через 10 мин, [лимита доставок нет](https://github.com/taskiq-python/taskiq-redis/blob/main/taskiq_redis/redis_broker.py) |
| arq | [0.28.0, 2026-04-16](https://pypi.org/pypi/arq/json) | [только поддержка](https://github.com/python-arq/arq/issues/510) | нативный | задача остаётся в очереди до конца; после kill повтор через `job_timeout`+10 с (по умолчанию 310 с), `max_tries`=5 ([worker.py](https://github.com/python-arq/arq/blob/main/arq/worker.py)); требует [`redis<6`](https://pypi.org/pypi/arq/0.28.0/json) |
| Dramatiq | [2.2.1, 2026-09-02](https://pypi.org/pypi/dramatiq/json) | активен | [middleware AsyncIO](https://dramatiq.io/cookbook.html), параллельность ограничена числом потоков | ack [после обработки](https://dramatiq.io/motivation.html); heartbeat [60 с](https://github.com/Bogdanp/dramatiq/blob/master/dramatiq/brokers/redis.py) |

- Celery: [память дочернего процесса не возвращается ОС](https://docs.celeryq.dev/en/stable/userguide/optimizing.html), есть `worker_max_memory_per_child`.
- Задачи в Redis переживают перезапуск только с persistence: с RDB теряется всё после последнего снимка, с AOF `everysec` — около 1 с ([Celery](https://docs.celeryq.dev/en/stable/getting-started/backends-and-brokers/redis.html), [Redis](https://redis.io/docs/latest/operate/oss_and_stack/management/persistence/)).
- Памяти worker в цифрах официальные источники не дают: **не измерено**.

## Факты: Redis и Valkey
- Redis 8+: [RSALv2 / SSPLv1 / AGPLv3 на выбор](https://redis.io/legal/licenses/); клиент redis-py — MIT. Valkey: [BSD-3](https://github.com/valkey-io/valkey/blob/unstable/COPYING), [9.2.2](https://valkey.io/download/), клиент [valkey-py](https://github.com/valkey-io/valkey-py) (MIT, форк redis-py). Работу библиотек очередей с Valkey я не проверял.
- Образ alpine (сжатый, amd64): Valkey [~22 МБ](https://hub.docker.com/r/valkey/valkey/tags), Redis [~36–45 МБ](https://hub.docker.com/_/redis/tags) в зависимости от ветки. Пустой Redis занимает [~3 МБ RAM](https://redis.io/docs/latest/develop/get-started/faq/).
- `maxmemory` по умолчанию [не ограничен](https://redis.io/docs/latest/develop/reference/eviction/). Политика одна на инстанс; буферы AOF в лимит не входят. `noeviction` отклоняет записи при заполнении, `allkeys-*` может удалить что угодно. Для смеси кэша и постоянных ключей Redis советует [два инстанса](https://redis.io/docs/latest/develop/reference/eviction/).
- Fork для RDB и AOF rewrite требует запаса памяти, в FAQ советуют [`vm.overcommit_memory=1`](https://redis.io/docs/latest/develop/get-started/faq/).

## Факты: rate limit
- Fixed window: `INCR` + `EXPIRE` атомарно, через MULTI или Lua ([INCR](https://redis.io/docs/latest/commands/incr/)). Точнее — sliding window и token bucket, тоже Lua ([туториал](https://redis.io/tutorials/howtos/ratelimiting/)).
- Официальной рекомендации fail-open/closed **не нашёл**. Предположение (инженерная практика): для входа и писем — fail-closed или резервный лимит, для кэша — fail-open.
- Сейчас уже есть: nginx по IP (extract 30/мин) и счётчики в PostgreSQL. `count_letter` пишет в **одной транзакции** с письмом, откат возвращает квоту; с Redis эта атомарность пропадёт. Вход использует `SELECT … FOR UPDATE` и прогрессивную паузу (нужен Lua), сброс пароля обнуляет счётчик входа в своей транзакции. Решение 2026-12-22 «без Redis» придётся заменить в `decisions.md`.

## Факты: async httpx, SSRF, trafilatura
- Подключение по IP + `Host` + `extensions={"sni_hostname"}` [документировано](https://www.python-httpx.org/advanced/extensions/) (пример синхронный). В lock httpx 0.29.0 и httpcore 1.0.9.
- **Ловушка:** пул сравнивает соединения [только по origin](https://github.com/encode/httpcore/blob/1.0.9/httpcore/_async/connection.py), без `sni_hostname`. Общий `AsyncClient` может отдать для host B соединение, проверенное сертификатом host A на том же IP. Оставить отдельный клиент на каждый hop.
- DNS: `loop.getaddrinfo` идёт в [пул потоков по умолчанию](https://docs.python.org/3/library/asyncio-eventloop.html); тайм-аут прерывает ожидание, но не поток.
- CPU-bound в event loop [блокирует все задачи](https://docs.python.org/3/library/asyncio-dev.html): выносить в executor, документация советует process pool. Поток проще, но GIL и память остаются в процессе.
- [`reset_caches()`](https://trafilatura.readthedocs.io/en/latest/troubleshooting.html) уже вызывается. Пик ~+190 МБ (замер на macOS, `decisions.md`).

## Что затрагивается
- `reader/fetch.py`: async-версия `_resolve_within`, `_request`, `fetch_html`, `_transport` (AsyncBaseTransport); `_SLOTS` уходит в concurrency worker; `_is_public` без изменений. `tests/unit/test_reader_fetch.py` (31 упоминание внутренних функций) переписывается.
- `api/reader_routes.py`: `kind=url` отвечает 202 + job id, новый GET статуса; `paste` остаётся синхронным. Нужны хранение результата с TTL (до 256 КБ после обрезки), привязка job к гостю, предел длины очереди вместо `import_busy`, коды ошибок в статусе. `app.py`: `no-store` для `/reader/` уже есть.
- `accounts/login_limits.py`, `service.py`, `password_reset.py` (и `throttle.py`, `mail_limits.py`, `mail/outbox.py`, если переносить квоты писем); тесты лимитов; `storage/email_cleanup.py` чистит `auth_throttle`.
- `reader/dictionary.py` + маршрут словаря: кэш с SHA версии словаря в ключе. `settings.py`: `REDIS_URL`.
- `mail/worker.py` не меняется: это образец heartbeat и graceful stop; переносить письма в новую очередь не нужно.
- `deploy/compose.production.yaml`: сервисы redis и worker (образ backend), healthcheck, `mem_limit`, volume, без публикации порта. `compose.vps.yaml`, `nginx.conf`: правки, вероятно, не нужны (GET под `/api/`, POST-лимит остаётся).
- `scripts/vps-deploy.sh`: `up` и `--remove-orphans` при откате новые сервисы покрывают; `pull` берёт только backend и proxy. Откат расходится со старым форматом очереди. `vps-job.sh` не бэкапит Redis (не нужно). `tests/unit/test_vps_deploy.py`, CI services, `compose.yaml`, Playwright-конфиг, `runbook.md`.
- Frontend: `reader/api.ts`, `ImportZone.tsx` (polling, отмена), e2e `reader*.spec.ts`.

Это больше 600 строк: нужны порции (Redis и лимиты; кэш; async fetch; очередь и API; frontend; deploy).

## Ограничения и риски
- Страница, роняющая worker по OOM, будет доставляться повторно: нужен предел попыток (для импорта 1–2) и `mem_limit`. У Taskiq Stream его придётся писать самому.
- Перенос в worker **не уменьшает** память: добавляются процесс и Redis. Выигрыш — OOM не убивает API, а параллельность 1 снижает пик с ~+400 до ~+190 МБ.
- При Redis down импорт по ссылке отвечает 503, `paste` продолжает работать.

## Варианты очереди
1. **Taskiq + RedisStreamBroker**: async, ack, интеграция с FastAPI; минусы — Alpha, малоизвестнее Celery, ретраи и лимит доставок настраивать самому.
2. **Celery**: самый узнаваемый; минусы — нет нативного async (теряется смысл asyncio + httpx), prefork, небезопасные для потерь умолчания.
3. **arq**: самый простой и подходит по гарантиям; минусы — maintenance only и старый redis-py.

Dramatiq — крепкие гарантии, но async в нём вторичен.

## Рекомендации
- **Очередь:** Taskiq, Stream-брокер, 1 процесс, extraction строго по одной, idle timeout минуты, свой предел попыток. Статус и результат — ключ Redis с TTL ~15 мин (проще миграции). Перед спекой — spike: kill -9 посреди задачи и замер RSS.
- **Сервер:** Valkey alpine (свободная лицензия, образ меньше), если spike подтвердит совместимость; иначе Redis 8.
- **Конфиг:** один инстанс, `maxmemory` ~64 МБ, `noeviction`, AOF `everysec`, пароль. Кэш: только найденные слова, TTL, ошибки записи игнорировать. Тогда чужой ввод не переполнит память.
- **Лимиты:** в Redis перенести только паузы входа (Lua); квоты писем оставить в PostgreSQL. При недоступности — fail-closed (503) или откат на текущую таблицу; первое проще, второе надёжнее, но это две реализации.
- **Кэш:** fail-open в БД с коротким тайм-аутом. Польза под вопросом (индексный запрос, HTTP-кэш уже есть): подавать как учебный cache-aside и измерить.
- **Extraction:** `asyncio.to_thread` + семафор 1; process pool с пересозданием процесса — только если замер покажет, что память не освобождается.

## Что осталось неизвестным
- RSS worker, Valkey и отдельного процесса extraction на VPS; хватит ли swap на время деплоя; реальный пик trafilatura на Linux.
- Совместимость taskiq-redis (`redis>=8`) с Valkey 9.2; поведение reclaim при пустом потоке и lock без тайм-аута (проверить spike).
- `sni_hostname` в `AsyncClient` — проверить тестом; поведение Taskiq после падения процесса на практике.
- Как Dramatiq ограничивает повторную доставку после kill: не проверял.

## T0: замеры (2026-12-25)

Docker на Mac (arm64), Python 3.13, Celery 5.7.0, prefork `--concurrency=1`, `redis:8-alpine`. На VPS (amd64, 1 vCPU) время будет больше.

| Проверка | Результат | Норма |
|---|---|---|
| Worker в простое | 65 МБ | ≤ 150 МБ |
| Redis в простое | 12 МБ | ≤ 20 МБ |
| Обычный текст 2 МБ | 124 МБ, 0,9 с | ≤ 350 МБ |
| 2 МБ из мелких тегов | 380–430 МБ, 16–110 с | **превышено** |
| С пределом 100 000 `<` | ≤ 110 МБ, ≤ 2,4 с (без worker) | |
| Атрибуты 2 МБ (572 тыс. `=`) | 328 МБ (без worker) | |
| Worker с `--memory=350m` на странице в пределах обоих лимитов | пик 220 МБ, OOM нет | |
| `kill -9` дочернего процесса | повторная доставка через 3 с | |
| `kill -9` контейнера | повторная доставка через ~104 с при `visibility_timeout` 60 с | |

Выводы: предел числа тегов (запасной вариант спеки) нужен: `<` и `=` не больше 100 000 каждый, иначе `too_large`; задача дольше `visibility_timeout` доставляется повторно, поэтому жёсткий тайм-аут 30 с обязателен. Сегодня тот же разбор идёт внутри API без ограничения по времени, предел это закрывает.

# Спека: усиление CI/CD

Статус: черновик по итогам ревью и интервью 2026-12-18 (режим HOLD SCOPE: чиним дыры текущего пайплайна, новых систем не строим). Исполнение — `docs/workflow.md`. Ресёрч не нужен: все факты взяты из `.github/workflows/*`, `scripts/vps-deploy.sh`, `deploy/nginx.conf` и API GitHub.

## Цель

Сделать так, чтобы правила процесса («merge только при зелёном CI», «выпуск не ломает прод») выполнялись машиной, а не только дисциплиной агента, и чтобы сбой выпуска был виден без захода в GitHub.

## Принятые решения (интервью)

| № | Решение |
|---|---|
| D1 | Ruleset на `main`: PR обязателен, обязательные checks, force-push и удаление запрещены, обход только владельцу. **Применяется только после отдельного «да» пользователя** и после того, как имена checks появились и стабильны (T6). |
| D2 | PR-job smoke: сборка `backend` и `proxy`, подъём стека compose, curl через proxy (T2). |
| D3 | Post-deploy smoke обязателен и бьёт в API через публичный URL; при красном `Deploy` или `Refresh Telegram signing keys` автоматически открывается GitHub issue (T3). |
| D4 | Миграции делаются обратно совместимыми (expand/contract): правило в docs и пункт чеклиста reviewer, автоматической проверки нет (T5). |
| D5 | Dependabot (uv, npm, github-actions, docker) + `pip-audit` + `npm audit` + shellcheck + actionlint (T4). |
| D6 | `push` только на `main`, PR через `pull_request`, быстрый путь для docs-only PR с сохранением имён checks, мягкие проверки правил `AGENTS.md` (T1). |

Решения этой спеки сверх интервью (проверить при согласовании):

- **H1.** Публичный URL сайта берётся из переменной окружения GitHub `PRODUCTION_URL` (environment `production`, не секрет). Нет переменной — post-deploy smoke падает с понятной ошибкой, а не молча пропускается. Задать её должен владелец (Settings → Environments → production → Variables).
- **H2.** `/openapi.json` через nginx недоступен как API: он падает в SPA-fallback и вернёт `200` с `index.html`. Поэтому smoke-проверка API — новый `GET /api/v1/health` (готовность: `SELECT 1`, ответ `{"status":"ok"}`, без авторизации, без данных). Внутренний healthcheck backend на `/openapi.json` не меняем.
- **H3.** Быстрый путь docs-only реализуется шагом определения области в тех же job (а не `paths-ignore` и не сторонним action): `paths-ignore` оставляет required check в статусе «ожидание» навсегда.

## Вне объёма

- Ускорение Deploy (кэш слоёв, параллельная сборка), пропуск выпуска при docs-only коммите, coverage, lint и unit-тесты фронта, `mypy` по `tests/`, проверка cron и внешняя копия бэкапа — в `BACKLOG.md`.
- CodeQL, скан образов, внешний uptime-монитор, staging-окружение, автоматический job проверки совместимости миграций «N-1».
- Обязательный approve от reviewer-человека (владелец один).
- Автослияние Dependabot-PR.

## Порядок и порции

Порядок важен: ruleset (T6) включается последним, когда все required checks уже существуют. T5 (docs по миграциям) должна быть слита до начала `Tasks/2026-12-18-email-auth`.

### T1. Триггеры CI, быстрый путь docs-only, мягкие проверки (≈120 строк)

- Цель: один прогон CI на коммит; docs-only PR идёт быстро; правила `AGENTS.md` видны в PR как предупреждения.
- Файлы: `.github/workflows/ci.yml` (триггеры; шаг `scope`), `.github/workflows/pr-hygiene.yml` (новый), `scripts/ci/pr-hygiene.sh` (новый), `tests/unit/test_pr_hygiene.py` (новый).
- Триггеры: `push: branches: [main]` и `pull_request`. Deploy по `workflow_run` с `event == push` и `branch == main` не меняется.
- Шаг `scope` в `quality` и `e2e`: список изменённых файлов относительно базы PR (`git diff --name-only <base>...HEAD`, `fetch-depth: 0` или fetch базы). На `push` в `main` — всегда полный прогон. Docs-only = все файлы подходят под `^(docs/|Tasks/|\.claude/)` или `\.md$`. Тяжёлые шаги — `if: steps.scope.outputs.code == 'true'`; job в docs-only завершается успешно под тем же именем. Любая ошибка определения области — полный прогон (fail-safe).
- `pr-hygiene.yml` (только `pull_request`, `permissions: contents: read`, **никогда не красный**: `continue-on-error`/код 0, предупреждения через `::warning::`): PR больше 600 строк (`git diff --shortstat`, без lock-файлов и `docs/screenshots`); новый или изменённый файл исходников больше 300 строк (тест/e2e — 400) вне списка долга из `AGENTS.md`; в сообщениях коммитов PR есть `Co-authored-by` или имена ИИ-ассистентов (Codex, OpenAI, Claude).
- Готово =
  - PR из ветки запускает CI один раз на коммит (проверить по `gh run list`);
  - docs-only PR проходит `quality` и `e2e` за секунды, PR с изменением в `src/` — полный прогон (проверить обоими PR);
  - в `scripts/ci/pr-hygiene.sh` логика отделена от workflow и покрыта unit-тестом на синтетических данных (порог ровно 600/601, коммит с `Co-authored-by`, файл ровно 300/301).
- Вне задачи: правки списка долга в `AGENTS.md`.

### T2. PR-smoke стека (≈150 строк)

- Цель: сломанный `Dockerfile`, `nginx.conf` или compose краснит PR, а не `main`.
- Файлы: `src/english_for_developers/api/health_routes.py` (новый, ≈20), роутер в `app.py`, `tests/api/test_health.py` (новый), `scripts/stack-smoke.sh` (новый), job `stack` в `ci.yml` (имя check — `Stack smoke (compose)`), правка `deploy/nginx.conf` только если `/api/v1/health` требует исключения из лимитов (по умолчанию нет).
- `GET /api/v1/health`: без авторизации, `SELECT 1` через сессию БД; БД недоступна — `503` с `{"code":"unavailable"}`; не пишет в лог тело и не отдаёт версии.
- `stack-smoke.sh`: временный env-файл с одноразовыми значениями (не секреты), `docker compose build`, `up -d postgres`, `run --rm migrate`, `run --rm import-content`, `up -d --wait`, curl через `127.0.0.1:${HTTP_PORT}`: `/nginx-health` → 200, `/` → 200 и содержит `<div id="root"`, `/api/v1/health` → 200 `{"status":"ok"}`, `/assets/` отдаётся; при падении — `docker compose logs --no-color --tail 200` и `ps`; `trap` всегда делает `down -v` (только проект smoke, имя проекта отдельное от prod).
- Job `stack` не зависит от `quality` (идёт параллельно), `timeout-minutes: 15`.
- Готово =
  - проверка падает на намеренно сломанном `COPY` в `Dockerfile` и на невалидном `nginx.conf` (проверено в черновых коммитах, затем возвращено);
  - `tests/api/test_health.py`: 200 при живой БД, 503 при ошибке БД (мутация: убрать запрос к БД — тест падает);
  - логи и env-файл smoke не содержат секретов.
- Вне задачи: кэш слоёв.

### T3. Post-deploy smoke и issue при сбое (≈110 строк)

- Цель: «зелёный» Deploy означает, что сайт и API реально отвечают; красный Deploy или сбой обновления ключей не остаётся незамеченным.
- Файлы: `scripts/smoke.sh` (новый, общий: `smoke.sh <base-url>`; используется и T2), `.github/workflows/deploy.yml` (шаг после SSH), `.github/workflows/notify-failure.yml` (новый), `tests/unit/test_smoke_script.py` (новый).
- Шаг в Deploy после `ssh`: `scripts/smoke.sh "$PRODUCTION_URL"` (до 5 попыток с паузой): `/` → 200 и содержит `id="root"`, `/api/v1/health` → 200. Нет `PRODUCTION_URL` — шаг красный с `::error::` (H1). Код выхода SSH шага сохраняется: smoke не маскирует его (если SSH уже красный, smoke не запускается, итог красный).
- `notify-failure.yml`: `workflow_run` на `Deploy` и `Refresh Telegram signing keys`, `types: [completed]`, `branches: [main]`; при `conclusion == failure` открывает issue «`<workflow>` failed on `<sha>`» с ссылкой на запуск и меткой `ci-failure`; если открытый issue с этой меткой и заголовком уже есть — комментарий вместо дубля; при следующем `success` того же workflow закрывает issue. `permissions: issues: write`, `contents: read`; в тексте нет секретов, только URL запуска, SHA и код выхода.
- Готово =
  - искусственно красный Deploy (неверный `PRODUCTION_URL` или `workflow_dispatch` с намеренной ошибкой) открывает issue; повторный красный запуск комментирует, зелёный закрывает;
  - `smoke.sh` в unit-тесте на локальном `http.server`: 200/200 → 0; API 500 → не 0; на `/` 200 без `id="root"` → не 0 (мутация: убрать проверку тела — тест падает);
  - пункт «health-check необязателен» в `docs/runbook.md` обновлён, `DEPLOY_HEALTH_URL` описан как дополнительная серверная проверка.
- Вне задачи: внешний мониторинг.

### T4. Dependabot, аудит, lint скриптов и workflows (≈90 строк)

- Цель: версии обновляются, известные уязвимости видны, скрипты деплоя и workflows линтуются.
- Файлы: `.github/dependabot.yml` (новый: `uv`, `npm` в `frontend/`, `github-actions`, `docker`; раз в неделю; `open-pull-requests-limit: 3`; группировка minor/patch), `.github/workflows/security.yml` (новый: `pip-audit` по lock-файлу, `npm audit --omit=dev --audit-level=high`; `pull_request` + расписание раз в неделю; **не** обязательный check, чтобы чужая уязвимость не блокировала merge), job `ci-lint` в `ci.yml` (shellcheck по `scripts/*.sh`, `scripts/ci/*.sh`, actionlint по `.github/workflows/*.yml`; версии инструментов закреплены; обязательный check), правки скриптов под замечания shellcheck (только то, что он находит, без рефакторинга).
- Готово =
  - `ci-lint` зелёный на `main` после правок и красный на скрипте с намеренной ошибкой (проверено в черновом коммите);
  - `security.yml` отрабатывает на PR и по расписанию, вывод не содержит секретов;
  - первый Dependabot-PR открыт и прошёл CI (проверить вручную после слияния; не блокирует закрытие задачи, но записывается в `docs/STATUS.md`, «Открыто»).
- Риск порции: объём правок под shellcheck неизвестен; если выходит за 600 строк — вынести правки скриптов в отдельный PR до T4.

### T5. Правило совместимости миграций (≈40 строк, только документы)

- Цель: откат кода после сбоя деплоя (`vps-deploy.sh` схему не откатывает) не ломает сайт.
- Файлы: `docs/pitfalls.md` (одна строка), `docs/decisions.md` (решение: expand/contract; почему нет автоматической проверки; ссылка на «Откат схемы» в runbook), `.claude/agents/reviewer.md` (пункт: для PR с миграцией проверять, что предыдущий релиз кода работает на новой схеме — нет удаления и переименования колонок и таблиц, новые колонки либо нулевые, либо с default, ограничения NOT NULL добавляются отдельным релизом), `docs/runbook.md` (одна строка в «Откат схемы и контента»).
- Готово = пункты на месте; `grep -rn "expand/contract" docs .claude` находит правило в четырёх файлах; файлы согласованы по формулировке.

### T6. Ruleset на `main` (≈50 строк; применение — только после отдельного «да»)

- Цель: зелёный CI технически обязателен для merge (D1).
- Файлы: `deploy/github/ruleset-main.json` (описание ruleset как код), `docs/runbook.md` (раздел «Защита ветки main»: как применить и откатить, как владельцу обойти в аварии), `docs/workflow.md` (в шаге 7: merge без `--admin`).
- Содержание ruleset: PR обязателен (0 обязательных approve), обязательные checks: `Python 3.13 quality`, `Browser E2E (Chromium)`, `Stack smoke (compose)`, `ci-lint`; ветка должна быть актуальна относительно `main` не требуется (иначе лишние перезапуски); блок force-push и удаления; bypass — владелец репозитория (роль admin), агент ею не пользуется.
- Предусловие: T1–T4 слиты, имена checks наблюдались хотя бы в одном PR (проверка `gh pr checks`).
- Применение: `gh api repos/MIK-EN/financial-reconciliation/rulesets --method POST --input deploy/github/ruleset-main.json` **только после явного «да» пользователя** (настройка репозитория, внешнее действие). Проверка: тестовый PR с красным checks не сливается через `gh pr merge`; прямой `git push origin main` отклоняется.
- Готово = ruleset применён и проверен обоими способами; откат — удаление ruleset по id (описан в runbook).

## Общие критерии приёмки

- Каждая порция проходит свой CI; после T6 `main` защищён.
- Размер порций по оценкам выше; суммарно ≈560 строк, режем на PR: (T1), (T2), (T3), (T4), (T5+T6 — документы и JSON). Превышение предела 600 в любой порции — стоп и вопрос пользователю.
- Новые скрипты — bash `set -euo pipefail`, без `set -x`, без вывода секретов; проходят shellcheck (после T4).
- По закрытию: `docs/STATUS.md` (раздел про выпуск и «Открыто»), `docs/runbook.md`, `docs/decisions.md`, `docs/pitfalls.md`; `grep -rn cicd-hardening`; папка задачи удаляется.

## Риски и допущения

- Допущение: имена checks в ruleset совпадают с `name:` job (`Python 3.13 quality`, `Browser E2E (Chromium)`); при переименовании ruleset ломает merge — имена менять только вместе с ruleset.
- Риск: быстрый путь docs-only определён по списку каталогов; изменение `.md`, влияющего на сборку (например `README.md` в `COPY` Dockerfile), попадёт в быстрый путь. `README.md` копируется в образ backend — исключить его из docs-only (оставить в «код»).
- Риск: post-deploy smoke с runner GitHub может быть недоступен для части сетей (VPN-ограничения сайта, `docs/STATUS.md`); если runner не достаёт сайт, шаг красный и issue откроется — это сигнал, а не ложное срабатывание, но проверить на первом выпуске.
- Допущение: `PRODUCTION_URL` задаёт владелец до слияния T3, иначе первый Deploy после T3 будет красным.

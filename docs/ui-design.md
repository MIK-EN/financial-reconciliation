# UI: дизайн-система «как есть»

Описывает то, что есть в `frontend/src`. Не путать с `docs/design.md` — это технический контракт онбординга. Источник правды по значениям — `:root` в `frontend/src/styles.css`.

## Правило цвета

Цвета (`#hex`, `rgb()`, `rgba()`, `hsl()`) пишутся только в блоке `:root` файла `styles.css`; везде в `src/**/*.css` и `*.tsx` — `var(--имя)`. Новый оттенок — сначала переменная в `:root`. Проверяет `frontend/e2e/design-tokens.spec.ts` (падает на любом новом хексе вне `:root`). Тёмной темы нет. Вне проверки (не сканируются): `frontend/index.html` (`<meta name="theme-color">`) и `frontend/public/favicon.svg`. Тест игнорирует хексы в комментариях, ссылки (`href="#add"`, `url(#x)`), id-селекторы; ловит `#hex`, `rgb/hsl/hwb/lab/lch/oklab/oklch/color()` и именованные цвета в значениях CSS (в TSX именованные не проверяются).

## Переменные `:root`

- Поверхности: `--bg`, `--surface`, `--surface-hover`, `--word-hover` (hover отмечаемого слова `.word` на лендинге и в онбординге), `--veil-bg` и `--veil-line` (полупрозрачная панель навигации).
- Линии: `--line`, `--line-strong`, `--line-input` (hover поля), `--line-soft` и `--line-select` (рамки карточек и выбора в учебнике).
- Текст: `--ink`, `--ink-hover`, `--ink-soft` и `--black` (градиент заголовка `.hero-title`), `--muted`, `--subtle`; на тёмном — `--on-dark`, `--on-dark-muted`, `--on-dark-subtle`.
- Акцент и маркер: `--accent` (ссылки, фокус, полоса прогресса чтения), `--marker` (+ `--marker-ink`, `--marker-hover`) — фирменная подсветка слова.
- Состояния: `--danger`, `--danger-ink`, `--danger-bg`, `--danger-line`, `--danger-input` (рамка невалидного поля); `--success-ink/-bg/-line`; `--warn-ink/-bg/-line`, `--warn-accent` (полоса «сложный текст»).
- Бренд: `--brand-telegram`.
- Кабинет: `--heat-0…4` (хитмап активности), `--heat-border`, `--heat-focus`. Тени: `--shadow-soft`.
- Прочее: `--ease` (кривая анимаций).

## Типографика

Шрифт Manrope Variable (`@fontsource-variable/manrope`), без других. Допустимые шаги размеров — только перечисленные классы:

- Заголовки `.heading-1…6` (60/48/36/30/24/20 px, вес 600; на телефоне уменьшаются в `@media (max-width: 720px)`); `.hero-title`.
- Подзаголовки `.title-1…4` (20/18/16/14 px, вес 500).
- Текст `.body-3` (16/24), `.body-6` (14/20), `.body-7` (18/28; текст читалки). `.muted` — цвет `--muted`.
- Подписи `.caption-1` (14/20), `.caption-3` (12/16, верхний регистр), `.caption-4`, `.caption-5` (12/16).
- Кнопочные размеры `.button-lg/md/sm`. Код в статьях — системный моно, 0,9 em.

## Кнопки и поля

- `.btn` (min-height 44 px, радиус 8, `:active` scale .98) + вариант: `.btn-primary` (чёрная), `.btn-secondary` (рамка), `.btn-ghost`, `.btn-marker` (жёлтая); `.btn-sm` (36 px), `.btn-block`, `.btn-telegram` (иконка цвета бренда). `:disabled` — opacity .6, курсор `progress`.
- Поле `.input`: 44 px, рамка `--line-strong`, hover `--line-input`, ошибка — `[aria-invalid="true"]` рамка `--danger-input`; текст ошибки `.field-error`.

## Читалка (DR13–DR23, как реализовано)

- Колонка 720 px по центру (`.reader-main`), абзац `.body-7` не шире 68ch; без карточки и теней. Конец статьи и футер — тоже ≤68ch.
- Код: блок `.reader-code` с горизонтальной прокруткой, строчный `code` на `--surface`; не кликается.
- Слово `.reader-word` (`span role="button"`): сохранено (`.is-saved`) — подчёркивание 3 px `--marker`, никогда не заливка; открыто (`.is-open`) — заливка `--marker`, текст `--marker-ink`; hover — `--surface-hover`; фокус — контур 2 px `--accent`.
- Попап `.word-popup`: 360 px под словом (у края — над), `role="dialog"`, появление 150 мс только по opacity, без scale; `prefers-reduced-motion` — без анимации. На экране ≤767 px (`PHONE_QUERY` в `Reader.tsx`; нижний отступ 50 vh в `reader.css` — тот же порог 767) — нижняя шторка `.word-popup-sheet`: ≤50% высоты, `safe-area-inset-bottom`; высота страницы при открытии не меняется. Остальная мобильная вёрстка читалки (шапка, верхний отступ, карточка повторения 2×2) — порог 720 px.
- Источник значения: в попапе пометка «IT» / «Викисловарь»; футер читалки: «Словарь: Wiktionary, CC BY-SA 4.0».
- Повторение: карточка `.review-card` (лемма; оборот — перевод, предложение с `.review-mark` и название статьи), 4 равных кнопки `.review-rate` в `.review-rates` (4 в ряд; ≤720 px — 2×2), Пробел показывает оборот, 1–4 оценивают.
- Кабинет: разделы строками — «На сегодня», «Мои слова», «Мои статьи»; ниже «Готовые наборы слов» (карточки).
- Не реализовано (задача T8): две колонки оригинал/перевод для ≥1024 px, перевод Chrome; сейчас всегда одна колонка.

## Доступность

- Общий `:focus-visible`: контур 2 px `--accent`, offset 2 px; у слов — offset 1 px.
- `prefers-reduced-motion`: глобально `animation: none`, transition 1 ms (`styles.css`); у попапа свой запрет.
- Статья — одна остановка Tab, внутри стрелки (←/→ слово, ↑/↓ абзац), Enter открывает попап, Esc закрывает; слова `span role="button"`, текст выделяется.
- Язык: `lang="en"` / `lang="ru"` на английском и русском фрагментах; «Сохранено» и статус повторения — `aria-live="polite"`; диалоги — `role="dialog"`.
- Скрытый текст для скринридера — `.visually-hidden`.

# HotPaste — для ШІ-помічників

Застосунок показує `.txt` і `.md` з обраної теки картками, які копіюються клавішею. Svelte 5 + Vite, настільна версія — Tauri 2 (Rust). Він править **справжні файли людини**, тож головне правило: краще відмовити, ніж утратити текст чи налаштування.

Докладніше: `GEMINI.md` (архітектура, правила Svelte), `PROJECT-CONTEXT.md` (випуски, сховище), `docs/RELEASING.md`.

## Запуск і перевірки

| Команда             | Навіщо                                          |
| ------------------- | ----------------------------------------------- |
| `npm run dev`       | вебверсія                                       |
| `npm run dev:tauri` | настільна версія (потрібен Rust)                |
| `npm run check`     | типи                                            |
| `npm test`          | юніт-тести                                      |
| `npm run lint`      | формат `.ts` (Prettier) і помилки (ESLint)      |
| `npm run test:e2e`  | Playwright                                      |

Перевірки на Rust: `cargo test --lib` у `src-tauri/`.

Кожен `git commit` сам піднімає версію (`.husky/pre-commit`). Руками її не міняйте.

## Де що лежить

- `src/lib/stores/fileSystemState.svelte.ts` — вкладки, картки й усі дії з файлами.
- `src/lib/services/fileSystem.ts` і `tauriFileSystem.ts` — дві реалізації одного інтерфейсу: браузер і застосунок. Зміна в одній майже завжди потрібна і в другій; спільне — у `configFile.ts`, `tabContents.ts`, `textEncoding.ts`.
- `src/lib/schemas/config.ts` — схема `_hotpaste.json`. Поля, якого тут немає, після читання не стане.
- `src/lib/stores/hotkeyState.svelte.ts` — клавіші та швидка вставка.
- `src-tauri/src/launch.rs` — запуск програм: межа безпеки.

## Чого не ламати

- `_hotpaste.json` змінюється лише через `editConfigs`. Непрочитані налаштування не перезаписуються.
- Непрочитаний файл — не зниклий: його запис і місце в порядку лишаються (`isUnreadable`).
- Файл пишеться назад у своєму кодуванні: UTF-8 або windows-1251 (`encoding`), решта лише для читання (`notUtf8`). Запис — через `encodeForCard`, копія — байтами.
- Наявний файл не перезаписується мовчки: `freeName`, `assertNameFree`.
- Закреслення пропускає рядок під час копіювання. Не певні, що рядок той самий, — позначка зникає (`utils/strikethrough.ts`).
- Рядок із вебвʼю ніколи не йде в `cmd`; схеми посилань — лише з `ALLOWED_URI_SCHEMES`.
- Ключі `localStorage` — лише через `services/storage.ts`, він додає префікс.

## Тести

Файлові дії перевіряйте на диску в памʼяті, `src/lib/services/fakeDisk.testkit.ts`: він працює для обох реалізацій. Справжніх тек людини не чіпайте.

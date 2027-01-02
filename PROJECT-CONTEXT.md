# HotPaste — Project Context

## 1. Профіль і хостинг

- **Профіль**: Desktop / Web SPA (Tauri 2 + Svelte 5 + Vite).
- **Хостинг**: GitHub Pages + Desktop App (Windows/Linux/macOS).
- **Стек**: Svelte 5 (Runes), Vite, Tailwind-free Vanilla CSS, VitePWA (`registerType: 'prompt'`).

## 2. Модель версіонування (VERSIONING-v11 § 1 & § 2)

- **Модель бампа**: автоматичний `patch` на кожен коміт через `.husky/pre-commit` → `scripts/bump-version.js` (`npm version patch --no-git-tag-version --force`), із синхронізацією `Cargo.toml`, `Cargo.lock` та `public/app-version.json`.
- **Джерело версії Tauri**: `"version": "../package.json"` у `src-tauri/tauri.conf.json` (`TAURI-VERSION-SOURCE`).
- **Впровадження версії**: константа `__APP_VERSION__` інжектується через Vite define.
- **Оновлення клієнта**: VitePWA з `ReloadPrompt` (`registerType: 'prompt'`) запобігає втраті відкритих даних; десктоп — `tauri-plugin-updater` із накладкою `src-tauri/tauri.conf.release.json`.

## 3. CI/CD та дозволи релізів (CI-CD-AND-TOOLS-v11 § 1.1)

- **Метод деплою**: OIDC GitHub Pages для вебу (`deploy.yml`); окремий реліз-job `tauri-action` у `release.yml` за тегом `v*`; окремий `shell.yml` для перевірки Rust-частини.
- **Виняток прав**: `contents: write` застосовується виключно в релізному job'і збірки та прикріплення артефактів Tauri (записаний виняток CI-CD-AND-TOOLS-v11 § 1.1).

## 4. Сховище (STORAGE-NAMESPACE-v11 § 1)

- **PROJECT_PREFIX**: `hotpaste_` у production, `hotpaste-dev_` у development; спільний із Web Storage, Cache API та IndexedDB.

## 5. Свідомі відхилення від v11

- **Vite SPA замість SvelteKit 3**: розділи `[server]`, `svelteKitConfig`, `#lib`, `src/env.ts`, `SEO`, `CLOUD-DATABASE`, `REALTIME-SESSIONS`, `ANALYTICS`, `AI-PROVIDERS`, `CUSTOM-DOMAIN`, `DEPLOY-ENVIRONMENTS` незастосовні.
- **Єдине джерело CSP**: `<meta http-equiv="Content-Security-Policy">` генерується у `vite.config.ts` зі SHA-256 інлайн-скриптів і діє в обох оболонках (`tauri.conf.json` має `csp: null`).
- **Тестова назва скрипта**: `npm test` (замість `test:unit`) лишається для зворотної сумісності з наявними інструкціями.
- **Fallback `cmd.exe` у `launcher.rs`**: дозволений лише для наявного на диску складного `.cmd`/`.bat` після `canonicalize`; прості скрипти розбираються й запускаються напряму без оболонки.

## Реєстр префіксів на спільному origin

Реєстр префіксів браузерного сховища (`localStorage` / `sessionStorage`) на спільному origin (`alik532ua.github.io`). Жоден префікс не є початком іншого (STORAGE-NAMESPACE-v10).

| Проєкт               | Префікс (prod)      | Префікс (dev)           | Призначення                      |
| -------------------- | ------------------- | ----------------------- | -------------------------------- |
| adoptananimal        | `adoptananimal_`    | `adoptananimal-dev_`    | Притулок для тварин              |
| VetCrewEmergency     | `vetcrewemergency_` | `vetcrewemergency-dev_` | Невідкладна ветеринарна допомога |
| VetCrewGames         | `vetcrewgames_`     | `vetcrewgames-dev_`     | Навчальні ветеринарні ігри       |
| DigitalWorkshop      | `digitalworkshop_`  | `digitalworkshop-dev_`  | Цифрова майстерня                |
| MindStep             | `mindstep_`         | `mindstep-dev_`         | Психологічний супровід           |
| Slovko               | `slovko_`           | `slovko-dev_`           | Гра в слова                      |
| CV                   | `cv-svelte_`        | `cv-svelte-dev_`        | Резюме та портфоліо              |
| as5.odesa.ua         | `as5.odesa.ua_`     | `as5.odesa.ua-dev_`     | Автостанція Одеса 5              |
| teatralo4ka.odesa.ua | `teatralo4ka_`      | `teatralo4ka-dev_`      | Театралочка Одеса                |
| HotPaste             | `hotpaste_`         | `hotpaste-dev_`         | Швидка вставка та нотатки        |
| AudioRemote          | `audioremote_`      | `audioremote-dev_`      | Аудіодошка та пульт керування    |
| DeviantBlaze         | `deviantblaze_`     | `deviantblaze-dev_`     | Медіа та графіка                 |

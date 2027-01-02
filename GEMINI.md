# HotPaste — AI-Agent Project Guide (UTF-8, LF)

Цей файл є оглядовим входом для AI-агентів (актуальні правила безпеки та команди також у `AGENTS.md`).

## 🏗️ Архітектурна модель

Проект побудований на **Svelte 5** та **Tauri v2**. Використовується чіткий розподіл на шари:

1.  **Services (`src/lib/services/`):** Чиста логіка та API (`fileSystem.ts`, `tauriFileSystem.ts`, `storage.ts`, `logService.svelte.ts`, `textEncoding.ts`).
2.  **Stores/States (`src/lib/stores/`, `src/lib/states/`):** Реактивний стан на базі Svelte 5 Runes (`$state`, `$derived`).
    *   `src/lib/stores/appState.svelte.ts` — головний фасад для UI.
    *   `src/lib/stores/uiState.svelte.ts` — стан інтерфейсу та модальних вікон.
    *   `src/lib/stores/fileSystemState.svelte.ts` — стан файлової системи та синхронізація даних.
    *   `src/lib/stores/hotkeyState.svelte.ts` — гарячі клавіші та швидка вставка.
    *   `src/lib/stores/configState.svelte.ts` — конфігурація застосунку.
3.  **Components (`src/lib/components/`):** UI-компоненти. Використовують `getState()` з `appState` або відповідні стори.

## 🔄 Потік даних (Data Flow)

1.  **Завантаження:** `fileSystemState` ініціює зчитування папок -> `tauriFileSystem` / `fileSystem` читає дані -> валідація через `Zod` (`src/lib/schemas/`) -> стан оновлюється.
2.  **Взаємодія:** Користувач клікає/тисне клавішу -> `appState` / `hotkeyState` викликає метод у `fileSystemState` або `uiState` -> Svelte 5 оновлює UI.

## 🎹 Система гарячих клавіш

*   Програма підтримує вкладки `snippets` (текст), `keyboard` (запуск програм) та `launcher` (запуск сайтів/сервісів).
*   Обробка клавіш централізована в `src/lib/stores/hotkeyState.svelte.ts`.
*   **Confirmation Logic:** Деякі дії вимагають багаторазового натискання (`confirmCount`). Стан модального вікна підтвердження зберігається в `uiState.activeActionConfirmation`.

## 🛠️ Правила розробки для AI

1.  **Runes Only:** Використовуй лише Svelte 5 Runes. Уникай Svelte 4 stores (`writable`).
2.  **Surgical Edits:** При зміні логіки перевіряй `appState.svelte.ts`, `fileSystemState.svelte.ts` та `hotkeyState.svelte.ts`.
3.  **Validation:** Будь-які зміни в структурі даних `_hotpaste.json` ПОВИННІ бути відображені в `src/lib/schemas/config.ts`.
4.  **Logging:** Використовуй `logService` (`src/lib/services/logService.svelte.ts`) замість `console.log`.
5.  **Encoding / EOL:** Усі текстові файли зберігаються в **UTF-8 без BOM із закінченнями LF** (контролює `.gitattributes`).
6.  **Testing:** Проєкт використовує Vitest (`npm test`), Playwright (`npm run test:e2e`) та Rust unit-тести (`cargo test --lib` у `src-tauri/`).
7.  **Local Storage:** Усі ключі `localStorage`/`sessionStorage` йдуть лише через `src/lib/services/storage.ts` / `sessionStore.ts` (префікс `hotpaste_` / `hotpaste-dev_`).
8.  **Sanitization:** Усі `{@html}` проходять лише через `DOMPurify` (`src/lib/security/sanitize.ts` або `src/lib/utils/sanitizer.ts`), без regex-фільтрів.

## 🚫 ЖОРСТКІ ОБМЕЖЕННЯ (ANTI-PATTERNS)

*   **НЕ використовуй Svelte 4 API:** Ніяких `writable`, `readable`, `derived` з `svelte/store`. Тільки `$state` і `$derived` з `svelte`.
*   **НЕ використовуй `<slot>`:** У Svelte 5 використовуй `{@render children()}` (Snippets).
*   **НЕ використовуй `on:click`:** Використовуй атрибути подій `onclick`.
*   **НЕ змінюй дані напряму без валідації:** Завжди пропускай дані через Zod схеми з `src/lib/schemas/`.
*   **НЕ зберігай дані без префікса:** Ніколи не використовуй `localStorage.setItem('config', ...)` без префікса `hotpaste_`.

## ✨ Приклади правильного коду

### 1. Компонент Svelte 5 (Runes)
```svelte
<script lang="ts">
  let { title, children } = $props();
  let count = $state(0);
  let doubled = $derived(count * 2);

  function increment() {
    count++;
  }
</script>

<div>
  <h1>{title}</h1>
  <button onclick={increment}>Count: {count} (Doubled: {doubled})</button>
  {@render children()}
</div>
```

### 2. Контролер (Стейт)
```typescript
// src/lib/states/myState.svelte.ts
export class MyState {
  value = $state("");

  constructor(initialValue: string = "") {
    this.value = initialValue;
  }

  updateValue(newValue: string) {
    this.value = newValue;
  }
}
export const myState = new MyState();
```

## 📁 Ключові файли

*   `src/lib/types.ts` — всі основні TypeScript інтерфейси.
*   `src-tauri/src/lib.rs` — бекенд на Rust (команди Tauri).
*   `src/lib/stores/appState.svelte.ts` — головний фасад (API для компонентів).

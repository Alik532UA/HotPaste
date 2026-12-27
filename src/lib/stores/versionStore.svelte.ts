// src/lib/stores/versionStore.svelte.ts
export type UpdateModalMode = "install" | "cache-cleanup";

let serverVersion = $state("0.0.0");
let previousVersion = $state<string | null>(null);
let isUpdateAvailable = $state(false);
let needsManualRestart = $state(false);
let mode = $state<UpdateModalMode>("cache-cleanup");

/**
 * Дія, яка справді ВСТАНОВИТЬ оновлення, — або `null`, якщо такої немає.
 *
 * Коли `installer === null`, вікно працює в режимі очищення старого кешу
 * (`cache-cleanup`): видаляє застарілий кеш оболонки, cookies і тимчасові
 * дані сесії після оновлення версії, не пересилаючи на порожню сторінку
 * релізів і не зачіпаючи налаштування користувача.
 */
let installer = $state<null | (() => Promise<void>)>(null);

export const versionStore = {
  get serverVersion() {
    return serverVersion;
  },
  get previousVersion() {
    return previousVersion;
  },
  get isUpdateAvailable() {
    return isUpdateAvailable;
  },
  get needsManualRestart() {
    return needsManualRestart;
  },
  get mode() {
    return mode;
  },
  get installer() {
    return installer;
  },

  setVersion(v: string) {
    serverVersion = v;
  },
  setPreviousVersion(v: string | null) {
    previousVersion = v;
  },
  setUpdate(status: boolean) {
    isUpdateAvailable = status;
  },
  setManualRestart(status: boolean) {
    needsManualRestart = status;
  },
  setMode(nextMode: UpdateModalMode) {
    mode = nextMode;
  },
  setInstaller(fn: null | (() => Promise<void>)) {
    installer = fn;
  },
};

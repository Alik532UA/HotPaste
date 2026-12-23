/** Спільне для обох файлових служб: що знайшлося в теці вкладки. */

import type { Card, Tab, TabConfigEntry } from "../types";

/** Шляхи — відносно вкладки, як ключі карток. */
export interface FolderContents {
  subfolders: string[];
  /** Файли й теки, які не прочиталися; порожній рядок — уся тека вкладки. */
  unreadable: string[];
  /** Є щось, крім текстів: порожня тека — вкладка, а тека з кодом — ні. */
  foreign: boolean;
}

const SERVICE_FOLDERS = new Set([
  "node_modules",
  "__pycache__",
  "$recycle.bin",
  "system volume information",
]);

/** Теки програм, а не людини: `.git`, `.assets`, `node_modules`… */
export const isServiceFolder = (name: string): boolean =>
  name.startsWith(".") || SERVICE_FOLDERS.has(name.toLowerCase());

/** Чи лежить картка в службовій теці: старі версії заводили картки й там. */
export const inServiceFolder = (cardKey: string): boolean =>
  cardKey.split("/").slice(0, -1).some(isServiceFolder);

/** Підпапка стає вкладкою, коли в ній є тексти, коли її налаштували або вона порожня. */
export const isTabFolder = (
  cards: Card[],
  found: FolderContents,
  own: TabConfigEntry | undefined,
  listed: TabConfigEntry | undefined,
): boolean =>
  cards.length > 0 ||
  found.unreadable.length > 0 ||
  !found.foreign ||
  Object.keys(own ?? {}).length > 0 ||
  listed !== undefined;

/**
 * Чи лежить картка там, де читання не вдалося. Про неї невідомо нічого: вона НЕ
 * зникла, і її налаштування чіпати не можна.
 */
export const isUnreadable = (tab: Tab, cardKey: string): boolean =>
  (tab.unreadable ?? []).some(
    (path) => path === "" || cardKey === path || cardKey.startsWith(`${path}/`),
  );

/** Спершу вкладки з номером за номером, далі решта за назвою. */
export function sortTabs(tabs: Tab[], order: string[]): void {
  const place = new Map(order.map((path, at) => [path, at]));
  tabs.sort(
    (a, b) =>
      (place.get(a.path) ?? order.length) -
        (place.get(b.path) ?? order.length) || a.path.localeCompare(b.path),
  );
}

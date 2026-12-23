/** Спільне для обох файлових служб: що знайшлося в теці вкладки. */

import type { Tab } from "../types";

/** Шляхи — відносно вкладки, як ключі карток. */
export interface FolderContents {
  subfolders: string[];
  /** Файли й теки, які не прочиталися; порожній рядок — уся тека вкладки. */
  unreadable: string[];
}

/**
 * Чи лежить картка там, де читання не вдалося. Про неї невідомо нічого: вона НЕ
 * зникла, і її налаштування чіпати не можна.
 */
export const isUnreadable = (tab: Tab, cardKey: string): boolean =>
  (tab.unreadable ?? []).some(
    (path) => path === "" || cardKey === path || cardKey.startsWith(`${path}/`),
  );

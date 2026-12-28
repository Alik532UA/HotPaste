/**
 * File System State — Manages directories, files, tabs, and metadata reconciliation.
 */

import type {
  Tab,
  Card,
  CardConfigEntry,
  HotPasteConfig,
  ShortcutInfo,
  TabType,
} from "../types";
import {
  createFileSystemService,
  type FileStamp,
  type IFileSystemService,
} from "../services/fileSystem";
import {
  ConfigUnreadableError,
  freeName,
  inDirectory,
  NameTakenError,
  NoTrashError,
  ServiceNameError,
} from "../services/configFile";
import {
  inServiceFolder,
  isServiceFolder,
  isUnreadable,
} from "../services/tabContents";
import { encodeForCard } from "../services/textEncoding";
import { logService } from "../services/logService.svelte";
import { uiState } from "./uiState.svelte";
import { hotkeyState } from "./hotkeyState.svelte";
import { QWERTY_CODES, getHotkeyLabel } from "../utils/keyboardLayout";
import {
  lineMarks,
  remapStrikethrough,
  verifyStrikethrough,
} from "../utils/strikethrough";

// --- Singleton state ---

let _fileSystemService: IFileSystemService | null = null;
export function getFSService() {
  if (!_fileSystemService) {
    _fileSystemService = createFileSystemService();
  }
  return _fileSystemService;
}

let tabs = $state<Tab[]>([]);
let isConnected = $state(false);
let rootName = $state("");

/**
 * Тека з минулого сеансу, якій бракує лише дозволу.
 *
 * Порожньо — пам'ятати нема чого. Непорожньо — на екрані має бути кнопка
 * «відновити», бо `requestPermission()` без жесту людини браузер відхиляє
 * завжди: мовчки відновити доступ тут неможливо в принципі.
 */
let pendingRootName = $state("");

// --- Getters ---

export const fsState = {
  get tabs() {
    return tabs;
  },
  get isConnected() {
    return isConnected;
  },
  get rootName() {
    return rootName;
  },
  get pendingRootName() {
    return pendingRootName;
  },
  get activeTab() {
    return tabs[uiState.activeTabIndex] ?? null;
  },
  get activeCards() {
    return this.activeTab?.cards ?? [];
  },

  // Actions
  connectDirectory,
  connectDefaultProject,
  restoreDirectory,
  resumeSavedDirectory,
  refreshTabs,
  saveCard,
  deleteCard,
  deleteCardsBatch,
  duplicateCard,
  moveCardToTab,
  moveCardToFolder,
  moveCard,
  moveCardRelative,
  renamePhysicalFile,
  createNewTab,
  deleteTab,
  renamePhysicalTab,
  saveTabSettings,
  updateTabSettings,
  updateTabAssignment,
  moveOrSwapTabAssignment,
  resetTabAssignmentsDisplayMode,
  duplicateTab,
  moveTab,
  toggleStrikethrough,
  saveCurrentTabConfig,
  saveTabOrder,
  startNewCardCreation,
  removeOrphanedConfig,
  linkFileManually,
  updateCardHotkey,
  resetCardHotkeyToDefault,
  resolveHotkeyConflict,
  saveCardSettings,
  updateCardSettings,
  copyCard,
  openTabInExplorer: (tab: Tab) => getFSService().openExplorer(tab.path),
};

// --- Записи налаштувань ---

/** Ключ картки в налаштуваннях вкладки: `папка/файл` або просто `файл`. */
export const getCardKey = (card: Pick<Card, "subfolder" | "fileName">) =>
  card.subfolder ? `${card.subfolder}/${card.fileName}` : card.fileName;

/** Тека на диску, у якій лежить підпапка вкладки (`null` — сама вкладка). */
const folderPath = (tab: Tab, subfolder: string | null): string =>
  subfolder ? inDirectory(tab.path, subfolder) : tab.path;

type Configs = Record<string, HotPasteConfig>;
let configQueue: Promise<unknown> = Promise.resolve();

/**
 * «Прочитати → змінити → записати» — ОДНИМ місцем і по одному.
 *
 * Налаштування читаються ПЕРЕД `change`, тож коли файл зіпсований, дія з диском
 * (перенести, видалити) не починається зовсім. Кинула вона сама — не пишеться
 * нічого.
 */
function editConfigs(
  paths: string[],
  change: (configs: Configs) => void | Promise<void>,
): Promise<void> {
  const work = async () => {
    const configs: Configs = {};
    for (const path of paths)
      configs[path] ??= await getFSService().readConfig(path);
    const before = new Map(
      Object.entries(configs).map(([path, c]) => [path, JSON.stringify(c)]),
    );
    await change(configs);
    for (const [path, config] of Object.entries(configs)) {
      if (JSON.stringify(config) !== before.get(path))
        await getFSService().writeConfig(path, config);
    }
  };
  const result = configQueue.then(work);
  configQueue = result.catch(() => {});
  return result;
}

/** Замінити ключ картки в порядку й записах. `null` — прибрати зовсім. */
function rekeyCard(
  config: HotPasteConfig,
  oldKey: string,
  newKey: string | null,
): boolean {
  if (config.tab?.order)
    config.tab.order = config.tab.order.flatMap((key) =>
      key === oldKey ? (newKey ?? []) : key,
    );
  const entry = config.cards?.[oldKey];
  if (!config.cards || !entry) return false;
  delete config.cards[oldKey];
  if (newKey !== null) config.cards[newKey] = entry;
  return true;
}

/**
 * Після запису на диск у файлу нові розмір і дата, а впізнають його за ними.
 * Не прочиталися — не біда: збереження вже відбулося.
 */
async function restamp(
  target: Card | CardConfigEntry | undefined,
  path: string,
): Promise<void> {
  if (!target) return;
  try {
    const stamp = await getFSService().stat(path);
    if ("filePath" in target) Object.assign(target, stamp);
    else target.fingerprint = stamp;
  } catch (err) {
    logService.warn("fsState", `No file stamp for ${path}`, err);
  }
}

const SAVE_DELAY_MS = 500;
const pendingSaves = new Map<
  string,
  { timer: ReturnType<typeof setTimeout>; save: () => Promise<unknown> }
>();

/** Відкладений запис на КОЖНУ вкладку свій: перехід на іншу його не підміняє. */
function saveLater(key: string, save: () => Promise<unknown>): void {
  clearTimeout(pendingSaves.get(key)?.timer);
  const timer = setTimeout(() => {
    pendingSaves.delete(key);
    void save();
  }, SAVE_DELAY_MS);
  pendingSaves.set(key, { timer, save });
}

/** Записати відкладене зараз: далі список перечитають із диска або вікно сховають. */
async function flushPendingSaves(): Promise<void> {
  const waiting = [...pendingSaves.values()];
  pendingSaves.clear();
  for (const { timer } of waiting) clearTimeout(timer);
  for (const { save } of waiting) await save();
}

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void flushPendingSaves();
  });
  window.addEventListener("pagehide", () => void flushPendingSaves());
}

/** Показати невдачу. Причину, яку людина може усунути, — її словами. */
function report(action: string, err: unknown, fallback: string): void {
  logService.log("error", action, err);
  const explained =
    err instanceof ConfigUnreadableError ||
    err instanceof NameTakenError ||
    err instanceof ServiceNameError;
  uiState.showToast(explained ? err.message : fallback, "error");
}

// --- Implementations ---

async function connectDirectory(): Promise<void> {
  const granted = await getFSService().requestAccess();
  if (!granted) return;

  pendingRootName = "";
  isConnected = true;
  rootName = getFSService().getRootName();
  await refreshTabs();
}

/**
 * Відновити теку з минулого сеансу — БЕЗ діалогу, при старті.
 *
 * Доти цього не було зовсім: дескриптор теки жив лише в пам'яті сторінки, тож
 * будь-яке перезавантаження зустрічало людину порожнім екраном і системним
 * діалогом. Для встановленого як застосунок HotPaste це означало, що кожне
 * відкриття починалося з вибору теки.
 *
 * Мовчки вдається не завжди, і це не збій: браузер питає дозволу окремо, а
 * `requestPermission()` поза жестом людини відхиляється ЗАВЖДИ. Тому другий
 * стан тут не «не вийшло», а «потрібне натискання» — і саме його показує
 * екран.
 */
async function restoreDirectory(): Promise<void> {
  const state = await getFSService().tryRestoreAccess();

  if (state === "granted") {
    isConnected = true;
    rootName = getFSService().getRootName();
    pendingRootName = "";
    await refreshTabs();
    return;
  }

  pendingRootName =
    state === "needs-gesture" ? getFSService().pendingRootName() : "";
}

/** Другий етап відновлення. Кликати ЛИШЕ з обробника натискання. */
async function resumeSavedDirectory(): Promise<void> {
  const granted = await getFSService().restoreAccessWithGesture();
  if (!granted) return;

  isConnected = true;
  rootName = getFSService().getRootName();
  pendingRootName = "";
  await refreshTabs();
}

async function connectDefaultProject(): Promise<void> {
  const success = await getFSService().setProjectRoot("default-project");
  if (!success) return;

  isConnected = true;
  rootName = getFSService().getRootName() + "/default-project";
  await refreshTabs();
}

async function refreshTabs(): Promise<void> {
  if (!getFSService().hasAccess()) return;

  await flushPendingSaves();
  logService.info("fsState", "Refreshing tabs from disk...");
  const oldActivePath = fsState.activeTab?.path;
  const oldActiveIndex = uiState.activeTabIndex;
  logService.info(
    "fsState",
    `refreshTabs: oldActivePath=${oldActivePath}, oldActiveIndex=${oldActiveIndex}`,
  );

  let loadedTabs: Tab[];
  try {
    loadedTabs = await getFSService().readDirectory();
  } catch (err) {
    // Сама тека недоступна. Те, що вже на екрані, лишається.
    report("Root folder is unreadable", err, "Не вдалося прочитати папку!");
    return;
  }
  reportUnreadable(loadedTabs);

  for (const tab of loadedTabs) {
    await reconcileTabMetadata(tab);
    autoAssignHotkeys(tab);
  }
  if (!loadedTabs.some((tab) => tab.path === "__root__")) {
    // Коренева вкладка без файлів не показується, а порядок решти — у ній.
    await getFSService()
      .readConfig("__root__")
      .catch((err) =>
        report(
          "Root config is unreadable",
          err,
          "Помилка читання налаштувань!",
        ),
      );
  }

  tabs = loadedTabs;

  // Update global hotkey map for the active tab
  hotkeyState.updateKeyMap(fsState.activeCards);

  if (oldActivePath) {
    const index = tabs.findIndex((t) => t.path === oldActivePath);
    logService.info(
      "fsState",
      `refreshTabs: found oldActivePath at index=${index}`,
    );
    if (index !== -1) {
      uiState.selectTab(index, tabs.length, tabs[index].type);
    } else {
      const safeIdx = Math.min(oldActiveIndex, tabs.length - 1);
      logService.info(
        "fsState",
        `refreshTabs: old path not found, using safeIdx=${safeIdx}`,
      );
      uiState.selectTab(safeIdx, tabs.length, tabs[safeIdx]?.type, false, true);
    }
  } else {
    logService.info("fsState", `refreshTabs: no oldActivePath, selecting 0`);
    uiState.selectTab(0, tabs.length, tabs[0]?.type, false, true);
  }
}

/** Коротко, на старті. Повний перелік показує сама вкладка. */
function reportUnreadable(loadedTabs: Tab[]): void {
  const paths = loadedTabs.flatMap((tab) =>
    (tab.unreadable ?? []).map((path) =>
      tab.path === "__root__" ? path : path ? `${tab.path}/${path}` : tab.path,
    ),
  );
  if (paths.length === 0) return;
  const more = paths.length > 2 ? ` та ще ${paths.length - 2}` : "";
  uiState.showToast(
    `Не прочитано: ${paths.slice(0, 2).join(", ")}${more}`,
    "error",
  );
}

async function reconcileTabMetadata(tab: Tab): Promise<void> {
  try {
    await editConfigs([tab.path], (configs) =>
      applyConfig(tab, configs[tab.path]),
    );
  } catch (err) {
    report(
      "Metadata reconciliation failed",
      err,
      "Помилка читання налаштувань вкладки!",
    );
  }
}

function applyConfig(tab: Tab, config: HotPasteConfig): void {
  if (config.cards && Object.keys(config.cards).length > 0) {
    const diskFileKeys = new Set(tab.cards.map(getCardKey));
    const configKeys = Object.keys(config.cards);
    const orphanedKeys = configKeys.filter(
      (k) =>
        !diskFileKeys.has(k) && !isUnreadable(tab, k) && !inServiceFolder(k),
    );

    if (orphanedKeys.length > 0) {
      const unrecognizedCards = tab.cards.filter(
        (c) => !config.cards![getCardKey(c)],
      );
      const stampOf = (file?: FileStamp) =>
        file && `${file.size}/${file.lastModified}`;
      const orphanStamps = orphanedKeys.map((key) =>
        stampOf(config.cards![key].fingerprint),
      );
      for (const orphanKey of orphanedKeys) {
        const orphanConfig = config.cards[orphanKey];
        if (!orphanConfig.fingerprint) continue;

        // Лише однозначно: файли з одного архіву мають спільну дату, і чужі
        // налаштування гірші за «файл не знайдено» з кнопкою «звʼязати».
        const stamp = stampOf(orphanConfig.fingerprint);
        const candidates = unrecognizedCards.filter(
          (c) => stampOf(c) === stamp,
        );
        const match =
          candidates.length === 1 &&
          orphanStamps.filter((other) => other === stamp).length === 1
            ? candidates[0]
            : undefined;

        if (match) {
          const newKey = getCardKey(match);
          config.cards[newKey] = { ...orphanConfig };
          delete config.cards[orphanKey];

          match.displayName = orphanConfig.displayName || null;
          match.icon = orphanConfig.icon || null;
          match.color = orphanConfig.color || null;
          match.borderColor = orphanConfig.borderColor || null;
          match.strikethrough = orphanConfig.strikethrough || [];
          match.name = match.displayName || match.fileName;
          match.hotkey = orphanConfig.hotkey || "";
          match.isCustomHotkey = orphanConfig.hotkey !== undefined;

          unrecognizedCards.splice(unrecognizedCards.indexOf(match), 1);
        } else {
          const ghostCard: Card = {
            id:
              tab.path === "__root__" ? orphanKey : `${tab.path}/${orphanKey}`,
            name:
              orphanConfig.displayName ||
              orphanKey.split("/").pop() ||
              orphanKey,
            displayName: orphanConfig.displayName || null,
            fileName: orphanKey.split("/").pop() || orphanKey,
            filePath:
              tab.path === "__root__" ? orphanKey : `${tab.path}/${orphanKey}`,
            content: "ФАЙЛ НЕ ЗНАЙДЕНО",
            extension: orphanKey.includes(".")
              ? `.${orphanKey.split(".").pop()}`
              : ".txt",
            hotkey: orphanConfig.hotkey || "",
            icon: orphanConfig.icon || "AlertTriangle",
            color: orphanConfig.color || null,
            borderColor: orphanConfig.borderColor || "#ff4b4b",
            strikethrough: orphanConfig.strikethrough || [],
            subfolder: orphanKey.includes("/")
              ? orphanKey.split("/").slice(0, -1).join("/")
              : null,
            size: 0,
            lastModified: 0,
            isMissing: true,
          };
          tab.cards.push(ghostCard);
        }
      }
    }
  }

  for (const card of tab.cards) {
    const saved = config.cards?.[getCardKey(card)];
    if (card.isMissing || !saved?.strikethrough) continue;
    card.strikethrough = verifyStrikethrough(
      card.content,
      saved.strikethrough,
      saved.strikethroughMarks,
    );
  }

  // Restore tab metadata (only override when present in tab config)
  if (config.tab) {
    if (config.tab.displayName !== undefined)
      tab.displayName = config.tab.displayName || null;
    if (config.tab.icon !== undefined) tab.icon = config.tab.icon || null;
    if (config.tab.color !== undefined) tab.color = config.tab.color || null;
    if (config.tab.type) tab.type = config.tab.type as TabType;
    if (config.tab.assignments) tab.assignments = config.tab.assignments;
    if (config.tab.launchers) tab.launchers = config.tab.launchers;
    if (config.tab.keyboardLayout)
      tab.keyboardLayout = config.tab.keyboardLayout;
    if (config.tab.defaultDisplayMode !== undefined)
      tab.defaultDisplayMode = config.tab.defaultDisplayMode;
    if (config.tab.navDefaultDisplayMode !== undefined)
      tab.navDefaultDisplayMode = config.tab.navDefaultDisplayMode;
    tab.name =
      tab.displayName || (tab.path === "__root__" ? "Файли" : tab.path);
  }

  const orderArr = config.tab?.order || [];
  // Старі файли порядку мали саме імʼя, без підпапки.
  const placeOf = (card: Card) => {
    const at = orderArr.indexOf(getCardKey(card));
    return at !== -1 ? at : orderArr.indexOf(card.fileName);
  };
  tab.cards.sort((a, b) => {
    const indexA = placeOf(a);
    const indexB = placeOf(b);
    if (indexA !== -1 && indexB !== -1) return indexA - indexB;
    if (indexA !== -1) return -1;
    if (indexB !== -1) return 1;
    return a.fileName.localeCompare(b.fileName);
  });
}

async function saveCurrentTabConfig(): Promise<boolean> {
  const tab = fsState.activeTab;
  return tab ? saveTabConfig(tab) : false;
}

/** `false` — не записано, і людині про це вже сказано. */
async function saveTabConfig(tab: Tab): Promise<boolean> {
  try {
    await editConfigs([tab.path], (configs) => {
      const config = configs[tab.path];
      config.cards ??= {};
      config.tab ??= {};

      const real = tab.cards.filter((card) => !card.isNewMock);
      const order = real.map(getCardKey);
      // Непрочитане лишається на своєму місці: картки немає, а файл є.
      config.tab.order?.forEach((key, at) => {
        if (isUnreadable(tab, key) && !order.includes(key))
          order.splice(at, 0, key);
      });
      config.tab.order = order;

      for (const card of real) {
        // Файлу немає: запис про нього — єдине, за чим його впізнають, коли
        // він повернеться чи знайдеться під іншим іменем.
        if (card.isMissing) continue;

        const cInfo = (config.cards[getCardKey(card)] ??= {});
        if (card.displayName) cInfo.displayName = card.displayName;
        else delete cInfo.displayName;
        if (card.isCustomHotkey) cInfo.hotkey = card.hotkey;
        else delete cInfo.hotkey;
        if (card.icon) cInfo.icon = card.icon;
        else delete cInfo.icon;
        if (card.color) cInfo.color = card.color;
        else delete cInfo.color;
        if (card.borderColor) cInfo.borderColor = card.borderColor;
        else delete cInfo.borderColor;
        cInfo.fingerprint = {
          size: card.size,
          lastModified: card.lastModified,
        };
        if (card.strikethrough?.length > 0) {
          cInfo.strikethrough = [...card.strikethrough];
          cInfo.strikethroughMarks = lineMarks(
            card.content,
            card.strikethrough,
          );
        } else {
          delete cInfo.strikethrough;
          delete cInfo.strikethroughMarks;
        }
      }
    });
    return true;
  } catch (err) {
    report("Failed to save tab config", err, "Налаштування не збережено!");
    return false;
  }
}

function debouncedSaveTabConfig(tab: Tab): void {
  saveLater(`tab:${tab.path}`, () => saveTabConfig(tab));
}

async function saveCard(card: Card, newContent: string): Promise<void> {
  try {
    // Спершу: непридатний для цього файлу текст не мусить нічого зачепити.
    const data = encodeForCard(card, newContent);
    let isNewCard = false;
    if (card.isNewMock || !card.filePath || card.filePath.startsWith("new-")) {
      isNewCard = true;
      const tab = fsState.activeTab;
      if (!tab) throw new Error("No active tab");

      const rawWords = newContent.trim().split(/\s+/).slice(0, 5);
      const suggestedName = rawWords.join(" ");
      const displayName =
        suggestedName.length > 100
          ? suggestedName.substring(0, 100)
          : suggestedName;

      // Generate safe filename: replace special chars with underscores, limit to 64 chars
      const safeBase = suggestedName
        .replace(/[^a-zA-Z0-9а-яА-ЯіїєґІЇЄҐ]/g, "_")
        .replace(/_+/g, "_")
        .replace(/^_|_$/g, "");
      let fileNameBase = safeBase || `snippet_${Date.now()}`;
      if (fileNameBase.length > 64)
        fileNameBase = fileNameBase.substring(0, 64);

      const existingFileNames = new Set(
        tab.cards.map((c) => c.fileName.toLowerCase()),
      );
      let finalFileName = `${fileNameBase}.txt`;
      let version = 1;
      // Питаємо й диск: файл міг зʼявитися щойно або не прочитатися.
      while (
        existingFileNames.has(finalFileName.toLowerCase()) ||
        (await getFSService().exists(
          inDirectory(folderPath(tab, card.subfolder), finalFileName),
        ))
      ) {
        version++;
        finalFileName = `${fileNameBase}_v${version}.txt`;
      }
      const fileName = finalFileName;

      // Correctly construct filePath including subfolder if present
      if (card.subfolder) {
        card.filePath =
          tab.path === "__root__"
            ? `__root__/${card.subfolder}/${fileName}`
            : `${tab.path}/${card.subfolder}/${fileName}`;
      } else {
        card.filePath =
          tab.path === "__root__"
            ? `__root__/${fileName}`
            : `${tab.path}/${fileName}`;
      }

      card.fileName = fileName;
      card.displayName = displayName;
      card.name = displayName;
    }

    // Ensure directory exists if it's a subfolder
    if (card.subfolder) {
      const parts = card.filePath.split("/");
      parts.pop(); // Remove filename
      const dirPath = parts.join("/");
      try {
        await getFSService().createDirectory(dirPath);
      } catch (dirErr) {
        logService.warn(
          "fsState",
          `Failed to ensure directory exists: ${dirPath}`,
          dirErr,
        );
      }
    }

    await getFSService().writeFile(card.filePath, data);
    card.strikethrough = remapStrikethrough(
      card.content,
      newContent,
      card.strikethrough,
    );
    card.content = newContent;
    await restamp(card, card.filePath);
    if (card.isNewMock) delete card.isNewMock;

    // CRITICAL: Save metadata to _hotpaste.json BEFORE refreshing tabs,
    // otherwise refreshTabs will wipe out the displayName we just set.
    const saved = await saveCurrentTabConfig();

    if (isNewCard) await refreshTabs();
    if (saved) uiState.showToast(`Збережено: ${card.name}`);
  } catch (err) {
    logService.log("error", "Failed to save card", err);
    const errorMsg = err instanceof Error ? err.message : String(err);
    uiState.showToast(`Помилка збереження: ${errorMsg}`, "error");
    throw err;
  }
}

/** Що буде з файлами: у застосунку вони йдуть у кошик, у браузері його немає. */
function deletionFate(count: number): string {
  if (getFSService().hasTrash)
    return count === 1 ? "Файл піде в кошик." : "Файли підуть у кошик.";
  return count === 1
    ? "Файл зникне назавжди: у браузері кошика немає."
    : "Файли зникнуть назавжди: у браузері кошика немає.";
}

async function deleteCard(card: Card): Promise<void> {
  const tab = fsState.activeTab;
  if (!tab) return;

  uiState.openActionConfirmation({
    card,
    title: "Видалення сніпета",
    message: `Ви впевнені, що хочете видалити "${card.name}"? ${deletionFate(1)}`,
    total: 1,
    onConfirm: () => removeCards(tab, [card]),
  });
}

async function deleteCardsBatch(cards: Card[]): Promise<void> {
  const tab = fsState.activeTab;
  if (!tab || cards.length === 0) return;

  uiState.openActionConfirmation({
    title: "Масове видалення",
    message: `Ви впевнені, що хочете видалити ${cards.length} сніпетів? ${deletionFate(cards.length)}`,
    total: 1,
    onConfirm: async () => {
      await removeCards(tab, cards);
      uiState.clearSelection();
    },
  });
}

async function removeCards(
  tab: Tab,
  cards: Card[],
  permanent = false,
): Promise<void> {
  const noTrash: Card[] = [];
  let removed = 0;
  try {
    await flushPendingSaves();
    await editConfigs([tab.path], async (configs) => {
      for (const card of cards) {
        try {
          await getFSService().deleteFile(card.filePath, permanent);
          rekeyCard(configs[tab.path], getCardKey(card), null);
          removed++;
        } catch (err) {
          if (err instanceof NoTrashError) noTrash.push(card);
          else
            logService.log("error", `Failed to delete ${card.filePath}`, err);
        }
      }
    });
    await refreshTabs();

    if (noTrash.length > 0) {
      askPermanent(`${noTrash.length} сніпетів`, () =>
        removeCards(tab, noTrash, true),
      );
    } else if (removed < cards.length) {
      uiState.showToast(`Видалено ${removed} з ${cards.length}`, "error");
    } else {
      uiState.showToast(
        cards.length === 1
          ? `Видалено: ${cards[0].name}`
          : `Видалено ${removed} сніпетів`,
      );
    }
  } catch (err) {
    report("Failed to delete cards", err, "Помилка видалення!");
  }
}

/** Кошика для цього диска немає — назавжди видаляємо лише після окремої згоди. */
function askPermanent(what: string, onConfirm: () => void): void {
  uiState.openActionConfirmation({
    title: "Кошика немає",
    message: `Для цього диска немає кошика. Видалити ${what} назавжди?`,
    total: 1,
    onConfirm,
  });
}

async function duplicateCard(card: Card): Promise<void> {
  const tab = fsState.activeTab;
  if (!tab) return;

  try {
    await flushPendingSaves();
    await editConfigs([tab.path], async (configs) => {
      const ext = card.extension;
      const nameWithoutExt =
        ext && card.fileName.endsWith(ext)
          ? card.fileName.slice(0, -ext.length)
          : card.fileName;
      const fileName = await getFSService().copyFile(
        card.filePath,
        `${nameWithoutExt}_copy${ext}`,
      );
      const { cards } = configs[tab.path];
      const original = cards?.[getCardKey(card)];
      if (cards && original) {
        const copy = structuredClone(original);
        cards[getCardKey({ ...card, fileName })] = copy;
        await restamp(
          copy,
          inDirectory(folderPath(tab, card.subfolder), fileName),
        );
      }
    });
    await refreshTabs();
    uiState.showToast(`Дубльовано: ${card.name}`);
  } catch (err) {
    report("Failed to duplicate card", err, "Помилка дублювання!");
  }
}

async function moveCardToTab(card: Card, targetTabPath: string): Promise<void> {
  const sourceTab = fsState.activeTab;
  if (!sourceTab || sourceTab.path === targetTabPath) return;

  try {
    await flushPendingSaves();
    await editConfigs([sourceTab.path, targetTabPath], async (configs) => {
      // Лягає в корінь цільової вкладки, можливо під іншим іменем.
      const newKey = await getFSService().moveFile(
        card.filePath,
        targetTabPath,
      );
      const key = getCardKey(card);
      const entry = configs[sourceTab.path].cards?.[key];
      if (entry) {
        const moved = { ...entry };
        (configs[targetTabPath].cards ??= {})[newKey] = moved;
        await restamp(moved, inDirectory(targetTabPath, newKey));
      }
      rekeyCard(configs[sourceTab.path], key, null);
    });
    await refreshTabs();
    uiState.showToast(`Переміщено у вкладку "${targetTabPath}"`);
  } catch (err) {
    report("Failed to move card to tab", err, "Помилка переміщення!");
  }
}

async function moveCardToFolder(
  card: Card,
  targetSubfolder: string | null,
): Promise<void> {
  const tab = fsState.activeTab;
  if (!tab || card.subfolder === targetSubfolder) return;

  try {
    await flushPendingSaves();
    await editConfigs([tab.path], async (configs) => {
      const target = folderPath(tab, targetSubfolder);
      if (targetSubfolder) await getFSService().createDirectory(target);
      const fileName = await getFSService().moveFile(card.filePath, target);
      const newKey = getCardKey({ subfolder: targetSubfolder, fileName });
      rekeyCard(configs[tab.path], getCardKey(card), newKey);
      await restamp(
        configs[tab.path].cards?.[newKey],
        inDirectory(target, fileName),
      );
    });
    await refreshTabs();
    uiState.showToast(
      targetSubfolder
        ? `Переміщено в папку "${targetSubfolder}"`
        : `Переміщено в корінь`,
    );
  } catch (err) {
    report(
      "Failed to move card to folder",
      err,
      "Помилка переміщення у папку!",
    );
  }
}

function moveCard(fromIndex: number, toIndex: number): void {
  const tab = fsState.activeTab;
  if (
    !tab ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= tab.cards.length ||
    toIndex >= tab.cards.length
  )
    return;
  const cardToMove = tab.cards[fromIndex];
  tab.cards.splice(fromIndex, 1);
  tab.cards.splice(toIndex, 0, cardToMove);
  debouncedSaveTabConfig(tab);
}

function moveCardRelative(card: Card, delta: number): void {
  const tab = fsState.activeTab;
  if (!tab) return;
  const fromIndex = tab.cards.findIndex((c) => c.filePath === card.filePath);
  if (fromIndex === -1) return;
  const toIndex = fromIndex + delta;
  if (toIndex < 0 || toIndex >= tab.cards.length) return;
  moveCard(fromIndex, toIndex);
}

async function renamePhysicalFile(
  card: Card,
  newFileName: string,
): Promise<void> {
  if (!newFileName || newFileName === card.fileName) return;
  if (!newFileName.includes(".")) newFileName += card.extension;

  const tab = fsState.activeTab;
  if (!tab) return;

  try {
    await flushPendingSaves();
    await editConfigs([tab.path], async (configs) => {
      await getFSService().renameFile(card.filePath, newFileName);
      const newKey = getCardKey({ ...card, fileName: newFileName });
      rekeyCard(configs[tab.path], getCardKey(card), newKey);
      await restamp(
        configs[tab.path].cards?.[newKey],
        inDirectory(folderPath(tab, card.subfolder), newFileName),
      );
    });
    await refreshTabs();
    uiState.showToast(`Файл перейменовано на ${newFileName}`);
  } catch (err) {
    report("Failed to rename file", err, "Помилка перейменування файлу!");
  }
}

async function createNewTab(
  name: string,
  type: TabType = "snippets",
): Promise<void> {
  try {
    if (isServiceFolder(name)) throw new ServiceNameError(name);
    if (await getFSService().exists(name)) throw new NameTakenError(name);
    await getFSService().createDirectory(name);
    await editConfigs([name], (configs) => {
      (configs[name].tab ??= {}).type = type;
    });

    await refreshTabs();
    uiState.showToast(`Вкладку "${name}" створно (${type})`);
  } catch (err) {
    report("Failed to create tab", err, "Помилка створення вкладки!");
  }
}

async function deleteTab(tab: Tab): Promise<void> {
  if (tab.path === "__root__") {
    uiState.showToast("Неможливо видалити кореневу вкладку", "error");
    return;
  }

  uiState.openActionConfirmation({
    title: "Видалення вкладки",
    message: `Ви впевнені, що хочете видалити вкладку "${tab.name}" з усіма файлами? ${deletionFate(2)}`,
    total: 2, // Double confirmation for tabs for safety
    onConfirm: () => removeTab(tab),
  });
}

async function removeTab(tab: Tab, permanent = false): Promise<void> {
  try {
    await flushPendingSaves();
    await editConfigs(["__root__"], async ({ __root__: root }) => {
      await getFSService().deleteDirectory(tab.path, permanent);
      if (root.tab?.tabOrder)
        root.tab.tabOrder = root.tab.tabOrder.filter((p) => p !== tab.path);
      if (root.tabs) delete root.tabs[tab.path];
    });
    await refreshTabs();
    uiState.showToast(`Вкладку "${tab.name}" видалено`);
  } catch (err) {
    if (err instanceof NoTrashError)
      askPermanent(`вкладку "${tab.name}"`, () => removeTab(tab, true));
    else report("Failed to delete tab", err, "Помилка видалення вкладки!");
  }
}

async function renamePhysicalTab(tab: Tab, newDirName: string): Promise<void> {
  if (!newDirName || newDirName === tab.path || tab.path === "__root__") return;
  try {
    if (isServiceFolder(newDirName)) throw new ServiceNameError(newDirName);
    const oldPath = tab.path;
    await flushPendingSaves();
    await editConfigs(["__root__"], async ({ __root__: root }) => {
      await getFSService().renameDirectory(oldPath, newDirName);
      if (root.tab?.tabOrder)
        root.tab.tabOrder = root.tab.tabOrder.map((p) =>
          p === oldPath ? newDirName : p,
        );
      if (root.tabs?.[oldPath]) {
        root.tabs[newDirName] = root.tabs[oldPath];
        delete root.tabs[oldPath];
      }
    });
    await refreshTabs();
    uiState.showToast(`Вкладку перейменовано на ${newDirName}`);
  } catch (err) {
    report("Failed to rename tab", err, "Помилка перейменування папки!");
  }
}

/**
 * Вікно налаштувань: нова назва теки разом з рештою. Назва — ОСТАННЬОЮ: після
 * неї список перечитано, і `tab` указує на теку, якої вже немає.
 */
async function saveTabSettings(
  tab: Tab,
  settings: Partial<Tab>,
  dirName: string,
): Promise<void> {
  if (await updateTabSettings(tab, settings))
    await renamePhysicalTab(tab, dirName);
}

/** Те саме для картки. */
async function saveCardSettings(
  card: Card,
  settings: Partial<Card>,
  fileName: string,
): Promise<void> {
  if (await updateCardSettings(card, settings))
    await renamePhysicalFile(card, fileName);
}

/** `false` — не записано, і людині про це вже сказано. */
async function updateTabSettings(
  tab: Tab,
  settings: Partial<Tab>,
): Promise<boolean> {
  Object.assign(tab, settings);
  if (settings.displayName === "") tab.displayName = null;
  tab.name = tab.displayName || (tab.path === "__root__" ? "Файли" : tab.path);

  // Пишемо ЛИШЕ ті поля, які справді змінювалися в `settings`: інакше збереження
  // налаштувань вкладки зі старим знімком `tab` у памʼяті мовчки затирає
  // `assignments`, додані ззовні (наприклад, через `hotpaste-cli`).
  const patch: Record<string, unknown> = {};
  if ("displayName" in settings) patch.displayName = tab.displayName;
  if ("icon" in settings) patch.icon = tab.icon;
  if ("color" in settings) patch.color = tab.color;
  if ("type" in settings) patch.type = tab.type;
  if ("assignments" in settings) patch.assignments = tab.assignments;
  if ("launchers" in settings) patch.launchers = tab.launchers;
  if ("keyboardLayout" in settings) patch.keyboardLayout = tab.keyboardLayout;
  if ("defaultDisplayMode" in settings)
    patch.defaultDisplayMode = tab.defaultDisplayMode;
  if ("navDefaultDisplayMode" in settings)
    patch.navDefaultDisplayMode = tab.navDefaultDisplayMode ?? null;

  try {
    await editConfigs(["__root__", tab.path], (configs) => {
      // У корені — перелік вкладок, а в самій теці — те саме, щоб її можна було
      // перенести на інший комп'ютер.
      if (tab.path !== "__root__") {
        const listed = (configs.__root__.tabs ??= {});
        listed[tab.path] = { ...listed[tab.path], ...patch };
      }
      configs[tab.path].tab = { ...configs[tab.path].tab, ...patch };
    });

    uiState.showToast(`Налаштування вкладки збережено`);
    return true;
  } catch (err) {
    report("Failed to save tab settings", err, "Налаштування не збережено!");
    return false;
  }
}

async function updateTabAssignment(
  keyCode: string,
  shortcut: ShortcutInfo | "none",
): Promise<void> {
  // Priority: 1. Tab from picker context, 2. Global active tab
  const targetTab = uiState.activeProgramPicker?.tab || fsState.activeTab;

  if (!targetTab) {
    logService.error("fsstate", "updateTabAssignment: No target tab found");
    return;
  }

  if (targetTab.type !== "keyboard") {
    logService.warn(
      "fsstate",
      `updateTabAssignment: Target tab "${targetTab.name}" is not a keyboard tab (type: ${targetTab.type})`,
    );
    return;
  }

  logService.info(
    "fsstate",
    `updateTabAssignment: Updating key ${keyCode} in tab "${targetTab.name}"`,
    shortcut,
  );

  // Ensure assignments is initialized
  if (!targetTab.assignments) targetTab.assignments = {};

  const normalizedShortcut: ShortcutInfo | "none" =
    shortcut === "none"
      ? "none"
      : (() => {
          const copy = { ...shortcut };
          if (!copy.displayMode || copy.displayMode === "default") {
            delete copy.displayMode;
          }
          return copy;
        })();

  // Create a new reference for reactivity in Svelte 5
  const newAssignments = { ...targetTab.assignments };

  if (normalizedShortcut === "none") {
    delete newAssignments[keyCode];
  } else {
    newAssignments[keyCode] = normalizedShortcut;
  }

  // Assign the NEW object back to trigger $derived updates
  targetTab.assignments = newAssignments;

  // Оновлюємо на диску ЛИШЕ одну клавішу, не затираючи паралельні зміни ззовні.
  const removedState: { prev: ShortcutInfo | null } = { prev: null };
  try {
    await editConfigs(["__root__", targetTab.path], (configs) => {
      const applyKey = (entry: {
        assignments?: Record<string, ShortcutInfo>;
      }) => {
        const next = { ...(entry.assignments ?? {}) };
        if (normalizedShortcut === "none") {
          if (entry === configs[targetTab.path].tab && next[keyCode]) {
            removedState.prev = { ...next[keyCode] };
          }
          delete next[keyCode];
        } else {
          next[keyCode] = normalizedShortcut;
        }
        entry.assignments = next;
      };
      const own = (configs[targetTab.path].tab ??= {});
      applyKey(own);
      targetTab.assignments = { ...own.assignments };
      if (targetTab.path !== "__root__") {
        const listed = (configs.__root__.tabs ??= {});
        const rootEntry = (listed[targetTab.path] ??= {});
        rootEntry.assignments = { ...own.assignments };
      }
    });
    if (normalizedShortcut === "none" && removedState.prev) {
      const restore = removedState.prev;
      const restoreLabel = restore.customLabel || restore.name;
      uiState.showToast(
        `Прибрано: ${restoreLabel} (${getHotkeyLabel(keyCode)})`,
        "success",
        {
          label: "Скасувати",
          onClick: () => {
            void updateTabAssignment(keyCode, restore);
          },
        },
      );
    } else {
      uiState.showToast(`Налаштування вкладки збережено`);
    }
  } catch (err) {
    report("Failed to save tab settings", err, "Налаштування не збережено!");
  }
}

async function moveOrSwapTabAssignment(
  fromKey: string,
  toKey: string,
  options?: { allowUndo?: boolean },
): Promise<void> {
  if (!fromKey || !toKey || fromKey === toKey) return;

  const targetTab = fsState.activeTab;
  if (!targetTab) {
    logService.error("fsstate", "moveOrSwapTabAssignment: No active tab found");
    return;
  }

  if (targetTab.type !== "keyboard") {
    logService.warn(
      "fsstate",
      `moveOrSwapTabAssignment: Target tab "${targetTab.name}" is not a keyboard tab (type: ${targetTab.type})`,
    );
    return;
  }

  type Outcome =
    | { kind: "noop" }
    | { kind: "move"; fromName: string }
    | { kind: "swap"; fromName: string; toName: string };

  const result: { outcome: Outcome } = { outcome: { kind: "noop" } };

  try {
    await editConfigs(["__root__", targetTab.path], (configs) => {
      const own = (configs[targetTab.path].tab ??= {});
      const next = { ...(own.assignments ?? {}) };
      const source = next[fromKey];
      if (!source) return;

      const dest = next[toKey];
      const fromName = source.customLabel || source.name;

      if (dest) {
        next[toKey] = source;
        next[fromKey] = dest;
        result.outcome = {
          kind: "swap",
          fromName,
          toName: dest.customLabel || dest.name,
        };
      } else {
        next[toKey] = source;
        delete next[fromKey];
        result.outcome = { kind: "move", fromName };
      }

      own.assignments = next;
      targetTab.assignments = { ...next };

      if (targetTab.path !== "__root__") {
        const listed = (configs.__root__.tabs ??= {});
        const rootEntry = (listed[targetTab.path] ??= {});
        rootEntry.assignments = { ...next };
      }
    });

    const undoAction =
      options?.allowUndo === false
        ? null
        : {
            label: "Скасувати",
            onClick: () => {
              void moveOrSwapTabAssignment(toKey, fromKey, {
                allowUndo: false,
              });
            },
          };

    if (result.outcome.kind === "swap") {
      uiState.showToast(
        `Поміняно місцями: ${result.outcome.fromName} ↔ ${result.outcome.toName}`,
        "success",
        undoAction,
      );
    } else if (result.outcome.kind === "move") {
      uiState.showToast(
        `Переміщено: ${result.outcome.fromName} (${getHotkeyLabel(fromKey)} → ${getHotkeyLabel(toKey)})`,
        "success",
        undoAction,
      );
    }
  } catch (err) {
    report(
      "Failed to move or swap tab assignment",
      err,
      "Не вдалося перемістити програму!",
    );
  }
}

async function resetTabAssignmentsDisplayMode(tab: Tab): Promise<number> {
  if (tab.type !== "keyboard") return 0;

  const result = { resetCount: 0 };

  try {
    await editConfigs(["__root__", tab.path], (configs) => {
      const own = (configs[tab.path].tab ??= {});
      const current = own.assignments ?? {};
      const next: Record<string, ShortcutInfo> = {};

      for (const [key, item] of Object.entries(current)) {
        if (item.displayMode && item.displayMode !== "default") {
          const copy = { ...item };
          delete copy.displayMode;
          next[key] = copy;
          result.resetCount++;
        } else if (item.displayMode === "default") {
          const copy = { ...item };
          delete copy.displayMode;
          next[key] = copy;
        } else {
          next[key] = item;
        }
      }

      if (result.resetCount === 0) return;

      own.assignments = next;
      tab.assignments = { ...next };

      if (tab.path !== "__root__") {
        const listed = (configs.__root__.tabs ??= {});
        const rootEntry = (listed[tab.path] ??= {});
        rootEntry.assignments = { ...next };
      }
    });

    if (result.resetCount > 0) {
      uiState.showToast(
        `Скинуто ${result.resetCount} клавіш до режиму за замовчуванням`,
      );
    } else {
      uiState.showToast(
        "Усі клавіші вже використовують режим за замовчуванням",
      );
    }
    return result.resetCount;
  } catch (err) {
    report(
      "Failed to reset key display modes",
      err,
      "Не вдалося скинути режими клавіш!",
    );
    return 0;
  }
}

async function duplicateTab(tab: Tab): Promise<void> {
  if (tab.path === "__root__") return;
  const fs = getFSService();
  let created: string | null = null;
  try {
    // Копія без непрочитаного виглядала б повною.
    if (tab.unreadable?.length) throw new Error("tab has unreadable files");
    await flushPendingSaves();
    const config = await fs.readConfig(tab.path);
    const newPath = await freeName(fs, "__root__", `${tab.path}_copy`);
    await fs.createDirectory(newPath);
    created = newPath;

    for (const card of tab.cards) {
      if (card.isMissing || card.isNewMock) continue;
      const target = folderPath({ ...tab, path: newPath }, card.subfolder);
      if (card.subfolder) await fs.createDirectory(target);
      await fs.copyFile(card.filePath, card.fileName, target);
    }
    await fs.writeConfig(newPath, config);
    await refreshTabs();
    uiState.showToast(`Вкладку дубльовано: ${newPath}`);
  } catch (err) {
    // Напівпорожня копія гірша за жодної. Прибираємо лише створене щойно тут.
    if (created) await fs.deleteDirectory(created, true).catch(() => {});
    report("Failed to duplicate tab", err, "Помилка дублювання вкладки!");
  }
}

async function saveTabOrder() {
  try {
    await editConfigs(["__root__"], ({ __root__: root }) => {
      (root.tab ??= {}).tabOrder = tabs
        .filter((t) => t.path !== "__root__")
        .map((t) => t.path);
    });
  } catch (err) {
    report("Failed to save tab order", err, "Порядок вкладок не збережено!");
  }
}

async function moveTab(fromIndex: number, toIndex: number): Promise<void> {
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= tabs.length ||
    toIndex >= tabs.length
  )
    return;
  const movedTab = tabs[fromIndex];
  tabs.splice(fromIndex, 1);
  tabs.splice(toIndex, 0, movedTab);
  saveLater("tabOrder", saveTabOrder);
}

function toggleStrikethrough(card: Card, lineIndex: number): void {
  const sIdx = card.strikethrough.indexOf(lineIndex);
  if (sIdx === -1) {
    card.strikethrough.push(lineIndex);
    card.strikethrough.sort((a, b) => a - b);
  } else {
    card.strikethrough.splice(sIdx, 1);
  }
  if (fsState.activeTab) debouncedSaveTabConfig(fsState.activeTab);
}

function startNewCardCreation(subfolder: string | null = null): void {
  const tab = fsState.activeTab;
  if (!tab) return;
  const tempId = `new-${Date.now()}`;
  const mockCard: Card = {
    id: tempId,
    name: "New Snippet",
    fileName: "",
    filePath: tempId,
    content: "",
    extension: ".txt",
    displayName: null,
    hotkey: "",
    icon: null,
    color: null,
    borderColor: null,
    strikethrough: [],
    subfolder: subfolder,
    size: 0,
    lastModified: 0,
    isNewMock: true,
  };

  if (subfolder) {
    // Insert after the last card in this subfolder
    const subfolderCards = tab.cards.filter((c) => c.subfolder === subfolder);
    if (subfolderCards.length > 0) {
      const lastIdx = tab.cards.indexOf(
        subfolderCards[subfolderCards.length - 1],
      );
      tab.cards.splice(lastIdx + 1, 0, mockCard);
    } else {
      tab.cards.push(mockCard);
    }
  } else {
    // Insert after the last root card
    const rootCards = tab.cards.filter((c) => !c.subfolder);
    if (rootCards.length > 0) {
      const lastIdx = tab.cards.indexOf(rootCards[rootCards.length - 1]);
      tab.cards.splice(lastIdx + 1, 0, mockCard);
    } else {
      tab.cards.unshift(mockCard);
    }
  }
}

async function removeOrphanedConfig(card: Card): Promise<void> {
  await changeOrphan(card, null, "Видалено з конфігурації");
}

async function linkFileManually(
  ghostCard: Card,
  realCard: Card,
): Promise<void> {
  await changeOrphan(ghostCard, getCardKey(realCard), "Зв'язок відновлено");
}

/** Прибрати запис про зниклий файл або віддати його наявному. */
async function changeOrphan(
  ghost: Card,
  newKey: string | null,
  done: string,
): Promise<void> {
  const tab = fsState.activeTab;
  if (!tab) return;
  try {
    await flushPendingSaves();
    await editConfigs([tab.path], (configs) => {
      if (!rekeyCard(configs[tab.path], getCardKey(ghost), newKey))
        throw new Error(`no config entry for ${getCardKey(ghost)}`);
    });
    await refreshTabs();
    uiState.showToast(done);
  } catch (err) {
    report(
      "Failed to change orphaned config",
      err,
      "Не вдалося змінити запис!",
    );
  }
}

async function updateCardHotkey(card: Card, newHotkey: string): Promise<void> {
  card.hotkey = newHotkey;
  card.isCustomHotkey = true; // Forcing it to be custom even if empty (Disabled mode)
  card.isHotkeyConflicting = false;
  if (!(await saveCurrentTabConfig())) return;
  await refreshTabs();
  uiState.showToast(
    newHotkey ? `Гарячу клавішу оновлено` : `Гарячу клавішу вимкнено`,
  );
}

async function resetCardHotkeyToDefault(card: Card): Promise<void> {
  card.hotkey = "";
  card.isCustomHotkey = false; // System will auto-assign
  if (!(await saveCurrentTabConfig())) return;
  await refreshTabs();
  uiState.showToast(`Повернуто до автоматичного призначення`);
}

async function resolveHotkeyConflict(selectedCard: Card): Promise<void> {
  const conflict = uiState.activeHotkeyConflict;
  const tab = fsState.activeTab;
  if (!conflict || !tab) return;
  selectedCard.hotkey = conflict.code;
  selectedCard.isCustomHotkey = true;
  selectedCard.isHotkeyConflicting = false;
  for (const card of tab.cards) {
    if (
      card !== selectedCard &&
      card.hotkey.toLowerCase() === conflict.code.toLowerCase()
    ) {
      card.hotkey = "";
      card.isCustomHotkey = true;
      card.isHotkeyConflicting = false;
    }
  }
  uiState.closeHotkeyConflict();
  if (!(await saveCurrentTabConfig())) return;
  await refreshTabs();
  uiState.showToast(`Гарячу клавішу закріплено за: ${selectedCard.name}`);
}

async function updateCardSettings(
  card: Card,
  settings: Partial<Card>,
): Promise<boolean> {
  const newHotkey =
    settings.hotkey !== undefined && settings.hotkey !== card.hotkey;
  Object.assign(card, settings);
  if (newHotkey) {
    card.isCustomHotkey = true;
    card.isHotkeyConflicting = false;
    // Автоматичні клавіші решти карток не мусять збігтися з обраною.
    if (fsState.activeTab) autoAssignHotkeys(fsState.activeTab);
  }
  if (settings.displayName === "") card.displayName = null;
  card.name = card.displayName || card.fileName;
  const saved = await saveCurrentTabConfig();
  if (saved) uiState.showToast(`Налаштування збережено: ${card.name}`);
  return saved;
}

async function copyCard(card: Card): Promise<void> {
  try {
    const lines = card.content.split("\n");
    const activeLines = lines.filter(
      (_, idx) => !card.strikethrough.includes(idx),
    );
    await navigator.clipboard.writeText(activeLines.join("\n"));
    uiState.showFlash(card.filePath);
    uiState.showToast(`Скопійовано: ${card.name}`);
  } catch (err) {
    logService.log("error", "Failed to copy card", err);
    uiState.showToast("Помилка копіювання!", "error");
  }
}

/**
 * Automatically assign hotkeys to cards that don't have a custom one.
 */
function autoAssignHotkeys(tab: Tab): void {
  // 1. Collect all explicitly assigned hotkeys to avoid them
  const takenKeys = new Set<string>();
  for (const card of tab.cards) {
    if (card.isCustomHotkey && card.hotkey) {
      takenKeys.add(card.hotkey.toLowerCase());
    }
  }

  // 2. Assign first available QWERTY keys to cards without custom hotkeys
  let qwertyIndex = 0;
  for (const card of tab.cards) {
    if (!card.isCustomHotkey) {
      // Find next free key in QWERTY layout
      while (
        qwertyIndex < QWERTY_CODES.length &&
        takenKeys.has(QWERTY_CODES[qwertyIndex].toLowerCase())
      ) {
        qwertyIndex++;
      }

      if (qwertyIndex < QWERTY_CODES.length) {
        card.hotkey = QWERTY_CODES[qwertyIndex];
        takenKeys.add(card.hotkey.toLowerCase());
        qwertyIndex++;
      } else {
        card.hotkey = ""; // No keys left
      }
    }
  }
}

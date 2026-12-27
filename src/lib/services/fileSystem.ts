/**
 * File System Service — Abstract interface and browser-based implementation.
 */

import type { Tab, Card, HotPasteConfig } from "../types";
import { CONFIG_FILENAME } from "../types";
import {
  assertNameFree,
  configPath,
  freeName,
  inDirectory,
  readConfigFile,
  splitPath,
} from "./configFile";
import {
  isServiceFolder,
  isTabFolder,
  sortTabs,
  type FolderContents,
} from "./tabContents";
import { decodeForCard, decodeStrict } from "./textEncoding";
import { TauriFileSystemService } from "./tauriFileSystem";
import { logService } from "./logService.svelte";
import { isTauri as isTauriRuntime } from "../utils/runtime";
import {
  clearDirectoryHandle,
  loadDirectoryHandle,
  saveDirectoryHandle,
} from "./directoryHandleStore";

export interface IFileSystemService {
  requestAccess(): Promise<boolean>;
  hasAccess(): boolean;
  getRootName(): string;
  readDirectory(): Promise<Tab[]>;
  readFile(path: string): Promise<string>;
  readFileAsBlob(path: string): Promise<Blob>;
  writeFile(
    path: string,
    content: string | Uint8Array<ArrayBuffer>,
  ): Promise<void>;
  exists(path: string): Promise<boolean>;
  /** Розмір і дата файлу: за ними його впізнають після перейменування. */
  stat(path: string): Promise<FileStamp>;
  /** Чи видалене можна повернути. Браузер кошика не має. */
  readonly hasTrash: boolean;
  /** У кошик; `NoTrashError` — для цього диска його немає. `permanent` — назавжди. */
  deleteFile(path: string, permanent?: boolean): Promise<void>;
  /** Кидає `NameTakenError`, якщо імʼя зайняте. */
  renameFile(path: string, newName: string): Promise<void>;
  /**
   * Копія в тій самій теці або в `targetDir`, переміщення — завжди в теку.
   * Зайняте імʼя не перезаписується; повертається СПРАВЖНЄ нове імʼя.
   */
  copyFile(path: string, newName: string, targetDir?: string): Promise<string>;
  moveFile(path: string, targetDir: string): Promise<string>;
  createDirectory(name: string): Promise<void>;
  deleteDirectory(path: string, permanent?: boolean): Promise<void>;
  renameDirectory(path: string, newName: string): Promise<void>;
  readConfig(tabPath: string): Promise<HotPasteConfig>;
  writeConfig(tabPath: string, config: HotPasteConfig): Promise<void>;
  setProjectRoot(path: string | null): Promise<boolean>;
  openExplorer(path: string): Promise<void>;
  /**
   * Спробувати відновити теку з минулого сеансу БЕЗ діалогу.
   *
   * Три відповіді, а не дві, і третя — головна:
   *  * `granted` — доступ є, можна читати;
   *  * `needs-gesture` — тека пам'ятається, але браузер хоче дозвіл, а
   *    `requestPermission()` без жесту людини відхиляється завжди. Тобто
   *    мовчки тут зробити вже нічого не можна, потрібна кнопка;
   *  * `none` — пам'ятати нема чого.
   */
  tryRestoreAccess(): Promise<RestoreState>;
  /** Другий етап відновлення. Кликати ЛИШЕ з обробника натискання. */
  restoreAccessWithGesture(): Promise<boolean>;
  /** Назва теки з минулого сеансу — для підпису кнопки відновлення. */
  pendingRootName(): string;
}

export interface FileStamp {
  size: number;
  lastModified: number;
}

/** Прочитаний файл картки. */
export type CardFile = Pick<Card, "content" | "encoding" | "notUtf8"> &
  FileStamp;

export type RestoreState = "granted" | "needs-gesture" | "none";

const SUPPORTED_EXTENSIONS = [".txt", ".md"];

/**
 * Browser-based implementation using File System Access API.
 */
class LocalFileSystemService implements IFileSystemService {
  readonly hasTrash = false;
  private rootHandle: FileSystemDirectoryHandle | null = null;

  async setProjectRoot(_path: string | null): Promise<boolean> {
    // Browser cannot set specific path without user interaction
    return false;
  }

  async openExplorer(_path: string): Promise<void> {
    logService.warn("FileSystem", "Open explorer not supported in browser");
  }

  /**
   * Дескриптор, відновлений зі сховища, якому ще бракує дозволу.
   *
   * Тримається окремо від `rootHandle` навмисно: `rootHandle` означає
   * «читати можна», і покласти сюди дескриптор без дозволу означало б, що
   * перше ж читання впаде з `NotAllowedError` десь усередині застосунку.
   */
  private pendingHandle: FileSystemDirectoryHandle | null = null;

  pendingRootName(): string {
    return this.pendingHandle?.name ?? "";
  }

  async tryRestoreAccess(): Promise<RestoreState> {
    const handle = await loadDirectoryHandle();
    if (!handle) return "none";

    try {
      const state = await handle.queryPermission({
        mode: "readwrite",
      });
      if (state === "granted") {
        this.rootHandle = handle;
        this.pendingHandle = null;
        return "granted";
      }
      if (state === "prompt") {
        this.pendingHandle = handle;
        return "needs-gesture";
      }
      /*
       * `denied` — людина колись відмовила саме цій теці. Кнопка
       * відновлення тут не спрацює ніколи, тож пам'ятати її шкідливо:
       * вона показувала б обіцянку, яку не можна виконати.
       */
      await clearDirectoryHandle();
      return "none";
    } catch (error) {
      // Теку перейменували, видалили або носій від'єднали — дескриптор
      // став непридатним, і другої спроби не буде.
      logService.warn("FileSystem", `Saved directory unusable: ${error}`);
      await clearDirectoryHandle();
      return "none";
    }
  }

  async restoreAccessWithGesture(): Promise<boolean> {
    const handle = this.pendingHandle;
    if (!handle) return false;

    try {
      const state = await handle.requestPermission({
        mode: "readwrite",
      });
      if (state !== "granted") return false;
      this.rootHandle = handle;
      this.pendingHandle = null;
      return true;
    } catch (error) {
      logService.error("FileSystem", `Restore denied: ${error}`);
      return false;
    }
  }

  async requestAccess(): Promise<boolean> {
    try {
      this.rootHandle = await window.showDirectoryPicker({
        mode: "readwrite",
      });
      this.pendingHandle = null;
      // Запам'ятовуємо ОДРАЗУ: діалог — єдина мить, коли дескриптор
      // точно є, і пропустити її означає знову питати після кожного
      // перезавантаження.
      await saveDirectoryHandle(this.rootHandle);
      return true;
    } catch (err) {
      logService.error("FileSystem", `Directory access denied: ${err}`);
      return false;
    }
  }

  hasAccess(): boolean {
    return this.rootHandle !== null;
  }

  getRootName(): string {
    return this.rootHandle?.name || "";
  }

  async readDirectory(): Promise<Tab[]> {
    if (!this.rootHandle) return [];

    const tabs: Tab[] = [];
    const rootFiles: Card[] = [];
    const rootUnreadable: string[] = [];
    const rootConfig = await this.readConfigOrEmpty("__root__");

    for await (const entry of this.rootHandle.values()) {
      const name = entry.name;
      if (entry.kind === "directory") {
        if (isServiceFolder(name)) continue;
        const config = await this.readConfigOrEmpty(name);
        const rootTabMeta = rootConfig.tabs?.[name] || {};
        const found: FolderContents = {
          subfolders: [],
          unreadable: [],
          foreign: false,
        };
        const cards = await this.readCardsFromDirectoryRecursive(
          entry,
          name,
          "",
          config,
          found,
        );

        if (isTabFolder(cards, found, config.tab, rootConfig.tabs?.[name])) {
          tabs.push({
            name:
              rootTabMeta.displayName ||
              config.tab?.displayName ||
              this.cleanName(name),
            displayName:
              rootTabMeta.displayName || config.tab?.displayName || null,
            hotkey: "",
            cards,
            subfolders: [...new Set(found.subfolders)].sort(),
            unreadable: found.unreadable,
            path: name,
            icon: rootTabMeta.icon || config.tab?.icon || null,
            color: rootTabMeta.color || config.tab?.color || null,
            type: config.tab?.type || rootTabMeta.type || "snippets",
            assignments:
              Object.keys(config.tab?.assignments ?? {}).length > 0
                ? config.tab!.assignments
                : rootTabMeta.assignments || {},
            keyboardLayout:
              config.tab?.keyboardLayout || rootTabMeta.keyboardLayout,
            defaultDisplayMode:
              config.tab?.defaultDisplayMode || rootTabMeta.defaultDisplayMode,
            navDefaultDisplayMode:
              config.tab?.navDefaultDisplayMode ||
              rootTabMeta.navDefaultDisplayMode,
          });
        }
      } else if (entry.kind === "file") {
        const ext = this.getExtension(name);
        if (SUPPORTED_EXTENSIONS.includes(ext) && name !== CONFIG_FILENAME) {
          const read = await this.readCardFile(entry, name);
          if (!read) {
            rootUnreadable.push(name);
            continue;
          }
          const cardConfig = rootConfig.cards?.[name] || {};
          rootFiles.push({
            id: `__root__/${name}`,
            name: cardConfig.displayName || this.cleanName(name),
            displayName: cardConfig.displayName || null,
            hotkey: cardConfig.hotkey || "",
            isCustomHotkey: cardConfig.hotkey !== undefined,
            filePath: `__root__/${name}`,
            fileName: name,
            extension: ext,
            subfolder: null,
            icon: cardConfig.icon || null,
            color: cardConfig.color || null,
            borderColor: cardConfig.borderColor || null,
            strikethrough: cardConfig.strikethrough || [],
            ...read,
          });
        }
      }
    }

    sortTabs(tabs, rootConfig.tab?.tabOrder ?? []);

    if (rootFiles.length > 0 || rootUnreadable.length > 0) {
      tabs.unshift({
        name: rootConfig.tab?.displayName || "Файли",
        displayName: rootConfig.tab?.displayName || null,
        hotkey: "",
        cards: rootFiles,
        subfolders: [],
        unreadable: rootUnreadable,
        path: "__root__",
        icon: rootConfig.tab?.icon || null,
        color: rootConfig.tab?.color || null,
        type: rootConfig.tab?.type || "snippets",
        assignments: rootConfig.tab?.assignments || {},
      });
    }

    return tabs;
  }

  async readFile(path: string): Promise<string> {
    return decodeStrict(await this.readBytes(path), splitPath(path).name);
  }

  async readFileAsBlob(path: string): Promise<Blob> {
    const handle = await this.getFileHandle(path);
    return await handle.getFile();
  }

  async stat(path: string): Promise<FileStamp> {
    const { size, lastModified } = await (
      await this.getFileHandle(path)
    ).getFile();
    return { size, lastModified };
  }

  async writeFile(
    path: string,
    content: string | Uint8Array<ArrayBuffer>,
  ): Promise<void> {
    const handle = await this.getFileHandle(path, true);
    const writable = await handle.createWritable();
    await writable.write(content);
    await writable.close();
  }

  async deleteFile(path: string): Promise<void> {
    const parts = path.split("/");
    const fileName = parts.pop()!;
    const dirPath = parts.join("/") || "__root__";
    const dirHandle = await this.getDirectoryHandle(dirPath);
    await dirHandle.removeEntry(fileName);
  }

  async exists(path: string): Promise<boolean> {
    const { dir, name } = splitPath(path);
    try {
      const parent = await this.getDirectoryHandle(dir);
      try {
        await parent.getFileHandle(name);
      } catch (error) {
        // Є, але тека, а не файл.
        if ((error as DOMException).name !== "TypeMismatchError") throw error;
      }
      return true;
    } catch (error) {
      if ((error as DOMException).name === "NotFoundError") return false;
      throw error;
    }
  }

  async renameFile(path: string, newName: string): Promise<void> {
    const { dir, name } = splitPath(path);
    try {
      await assertNameFree(this, dir, name, newName);
      const content = await this.readBytes(path);
      const target = inDirectory(dir, newName);

      if (name.toLowerCase() === newName.toLowerCase()) {
        // Той самий файл: «записати нове, видалити старе» видалило б обидва.
        const spare = inDirectory(
          dir,
          await freeName(this, dir, `${name}.tmp`),
        );
        await this.writeFile(spare, content);
        await this.deleteFile(path);
        await this.writeFile(target, content);
        await this.deleteFile(spare);
        return;
      }
      await this.writeFile(target, content);
      await this.deleteFile(path);
    } catch (err) {
      logService.error(
        "FileSystem",
        `Failed to rename file: ${path} to ${newName}`,
        err,
      );
      throw err;
    }
  }

  async copyFile(
    path: string,
    newName: string,
    targetDir = splitPath(path).dir,
  ): Promise<string> {
    try {
      const content = await this.readBytes(path);
      const name = await freeName(this, targetDir, newName);
      await this.writeFile(inDirectory(targetDir, name), content);
      return name;
    } catch (err) {
      logService.error("FileSystem", `Failed to copy file: ${path}`, err);
      throw err;
    }
  }

  async moveFile(path: string, targetDir: string): Promise<string> {
    const name = await this.copyFile(path, splitPath(path).name, targetDir);
    await this.deleteFile(path);
    return name;
  }

  async createDirectory(name: string): Promise<void> {
    if (!this.rootHandle) return;
    const parts = name.split("/").filter((p) => p !== "__root__");
    let current = this.rootHandle;
    for (const part of parts) {
      current = await current.getDirectoryHandle(part, { create: true });
    }
  }

  async deleteDirectory(path: string): Promise<void> {
    if (!this.rootHandle || path === "__root__") return;
    await this.rootHandle.removeEntry(path, { recursive: true });
  }

  async renameDirectory(_path: string, _newName: string): Promise<void> {
    // Перейменування теки тут — це перенесення всіх файлів, і його не написано.
    // Мовчазне «готово» переписало б налаштування на теку, якої немає.
    throw new Error("Rename directory is not implemented for browser");
  }

  async readConfig(tabPath: string): Promise<HotPasteConfig> {
    return readConfigFile(this, tabPath);
  }

  /** Для показу: одна зіпсована вкладка не ховає решти. Писати з цього не можна. */
  private async readConfigOrEmpty(tabPath: string): Promise<HotPasteConfig> {
    return this.readConfig(tabPath).catch(() => ({ tab: {}, cards: {} }));
  }

  async writeConfig(tabPath: string, config: HotPasteConfig): Promise<void> {
    await this.writeFile(configPath(tabPath), JSON.stringify(config, null, 2));
  }

  private async readCardsFromDirectoryRecursive(
    dirHandle: FileSystemDirectoryHandle,
    tabDir: string,
    currentSubDir: string,
    config: HotPasteConfig,
    found: FolderContents,
  ): Promise<Card[]> {
    const cards: Card[] = [];
    const entries: (FileSystemFileHandle | FileSystemDirectoryHandle)[] = [];
    try {
      for await (const entry of dirHandle.values()) entries.push(entry);
    } catch (err) {
      logService.error(
        "FileSystem",
        `Unreadable folder: ${dirHandle.name}`,
        err,
      );
      found.unreadable.push(currentSubDir);
    }

    for (const entry of entries) {
      if (entry.kind === "file") {
        const ext = this.getExtension(entry.name);
        if (
          SUPPORTED_EXTENSIONS.includes(ext) &&
          entry.name !== CONFIG_FILENAME
        ) {
          const relativeFilePath = currentSubDir
            ? `${currentSubDir}/${entry.name}`
            : entry.name;
          const read = await this.readCardFile(entry, relativeFilePath);
          if (!read) {
            found.unreadable.push(relativeFilePath);
            continue;
          }
          const cardConfig = config.cards?.[relativeFilePath] || {};

          cards.push({
            id: `${tabDir}/${relativeFilePath}`,
            name: cardConfig.displayName || this.cleanName(entry.name),
            displayName: cardConfig.displayName || null,
            hotkey: cardConfig.hotkey || "",
            isCustomHotkey: cardConfig.hotkey !== undefined,
            filePath: `${tabDir}/${relativeFilePath}`,
            fileName: entry.name,
            extension: ext,
            subfolder: currentSubDir || null,
            icon: cardConfig.icon || null,
            color: cardConfig.color || null,
            borderColor: cardConfig.borderColor || null,
            strikethrough: cardConfig.strikethrough || [],
            ...read,
          });
        } else if (entry.name !== CONFIG_FILENAME) {
          found.foreign = true;
        }
      } else if (isServiceFolder(entry.name)) {
        found.foreign = true;
      } else {
        const subDir = currentSubDir
          ? `${currentSubDir}/${entry.name}`
          : entry.name;
        found.subfolders.push(subDir);
        const subCards = await this.readCardsFromDirectoryRecursive(
          entry,
          tabDir,
          subDir,
          config,
          found,
        );
        cards.push(...subCards);
      }
    }
    return cards;
  }

  /** `null` — не прочитався: зайнятий, без дозволу, лише в хмарі. */
  private async readCardFile(
    handle: FileSystemFileHandle,
    path: string,
  ): Promise<CardFile | null> {
    try {
      const file = await handle.getFile();
      const { size, lastModified } = file;
      return {
        ...decodeForCard(await file.arrayBuffer()),
        size,
        lastModified,
      };
    } catch (err) {
      logService.error("FileSystem", `Unreadable file: ${path}`, err);
      return null;
    }
  }

  private async getFileHandle(
    path: string,
    create = false,
  ): Promise<FileSystemFileHandle> {
    if (!this.rootHandle) throw new Error("No root handle");
    const parts = path.split("/");
    if (parts[0] === "__root__") parts.shift();

    let current: FileSystemDirectoryHandle = this.rootHandle;
    while (parts.length > 1) {
      current = await current.getDirectoryHandle(parts.shift()!, { create });
    }
    return current.getFileHandle(parts[0], { create });
  }

  private async getDirectoryHandle(
    path: string,
  ): Promise<FileSystemDirectoryHandle> {
    if (!this.rootHandle) throw new Error("No root handle");
    const parts = path.split("/").filter((p) => p !== "__root__");
    if (parts.length === 0) return this.rootHandle;

    let current: FileSystemDirectoryHandle = this.rootHandle;
    for (const part of parts) {
      current = await current.getDirectoryHandle(part);
    }
    return current;
  }

  /** Байти, а не текст: копія й перейменування не сміють міняти кодування. */
  private async readBytes(path: string) {
    const file = await this.readFileAsBlob(path);
    return new Uint8Array(await file.arrayBuffer());
  }

  private getExtension(f: string): string {
    const i = f.lastIndexOf(".");
    return i >= 0 ? f.slice(i).toLowerCase() : "";
  }
  private cleanName(n: string): string {
    const i = n.lastIndexOf(".");
    const w = i >= 0 ? n.slice(0, i) : n;
    return w.replace(/^\d+[_\-\s]+/, "") || w;
  }
}

/**
 * Singleton factory
 */
export function createFileSystemService(): IFileSystemService {
  // Determine if running in Tauri environment
  const isTauri = isTauriRuntime();

  if (isTauri) {
    return new TauriFileSystemService();
  }

  return new LocalFileSystemService();
}

/**
 * Tauri 2.0 File System Service implementation.
 * Uses @tauri-apps/plugin-fs and @tauri-apps/api/path.
 */

import { decodeForCard, decodeStrict } from "./textEncoding";
import type {
  CardFile,
  FileStamp,
  IFileSystemService,
  RestoreState,
} from "./fileSystem";
import type { Tab, Card, HotPasteConfig } from "../types";
import { CONFIG_FILENAME } from "../types";
import {
  assertNameFree,
  configPath,
  freeName,
  NoTrashError,
  readConfigFile,
  splitPath,
} from "./configFile";
import * as fs from "@tauri-apps/plugin-fs";
import * as path from "@tauri-apps/api/path";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { logService } from "./logService.svelte";
import { storage } from "./storage";
import {
  isServiceFolder,
  isTabFolder,
  sortTabs,
  type FolderContents,
} from "./tabContents";

/** Шлях до обраної теки. Дозвіл на неї памʼятає `tauri-plugin-persisted-scope`. */
const ROOT_KEY = "hp_custom_root";

export class TauriFileSystemService implements IFileSystemService {
  private customRoot: string | null = null;
  private isCustomPath = false;
  /** Обрана колись тека, якої зараз немає: диск відʼєднано або її перенесли. */
  private missingRoot: string | null = null;
  readonly hasTrash = true;

  private async getApi() {
    return { fs, path };
  }

  async setProjectRoot(pathStr: string | null): Promise<boolean> {
    this.customRoot = pathStr;
    storage.remove(ROOT_KEY);
    this.isCustomPath = false; // Internal project roots are relative to HotPaste documents folder
    if (pathStr) {
      // Ensure directory exists
      try {
        const { fs } = await this.getApi();
        const fullPath = await this.resolvePath("__root__");
        if (!(await fs.exists(fullPath))) {
          await fs.mkdir(fullPath, { recursive: true });
        }
        return true;
      } catch (err) {
        logService.error("TauriFS", `Failed to set project root: ${err}`);
        return false;
      }
    }
    return true;
  }

  private async resolvePath(pathStr: string): Promise<string> {
    const { path } = await this.getApi();

    let fullBase: string;
    if (this.isCustomPath && this.customRoot) {
      fullBase = this.customRoot;
    } else {
      const base = await path.documentDir();
      if (this.customRoot) {
        fullBase = await path.join(base, "HotPaste", this.customRoot);
      } else {
        fullBase = await path.join(base, "HotPaste");
      }
    }

    if (pathStr === "__root__") return fullBase;
    if (pathStr.startsWith("__root__/")) {
      return await path.join(fullBase, pathStr.replace("__root__/", ""));
    }
    return await path.join(fullBase, pathStr);
  }

  async requestAccess(): Promise<boolean> {
    try {
      const selected = await openDialog({
        directory: true,
        multiple: false,
        // Без цього дозвіл дістає лише верхній рівень, а вкладки — це підпапки.
        recursive: true,
        title: "Виберіть папку для HotPaste",
      });

      if (selected && typeof selected === "string") {
        this.customRoot = selected;
        this.isCustomPath = true;
        this.missingRoot = null;
        storage.set(ROOT_KEY, selected);
        logService.info("TauriFS", `Selected custom directory: ${selected}`);
        return true;
      }

      // If cancelled, keep current or default
      if (!this.customRoot) {
        const { fs } = await this.getApi();
        const root = await this.resolvePath("__root__");
        if (!(await fs.exists(root))) {
          await fs.mkdir(root, { recursive: true });
        }
      }
      return !!this.customRoot;
    } catch (err) {
      logService.error("TauriFS", `Tauri FS access error: ${err}`);
      return false;
    }
  }

  hasAccess(): boolean {
    return true;
  }

  /*
   * Стандартна тека — `Документи/HotPaste`, і питати на неї нічого не треба.
   * Обрана людиною запамʼятовується шляхом. Якщо її зараз немає, стандартна
   * НЕ відкривається мовчки: це виглядало б так, ніби всі дані зникли.
   */
  async tryRestoreAccess(): Promise<RestoreState> {
    const saved = storage.get(ROOT_KEY);
    if (!saved) return "granted";

    const { fs } = await this.getApi();
    if (await fs.exists(saved).catch(() => false)) {
      this.customRoot = saved;
      this.isCustomPath = true;
      this.missingRoot = null;
      return "granted";
    }
    logService.warn("TauriFS", `Saved directory is unavailable: ${saved}`);
    this.missingRoot = saved;
    return "needs-gesture";
  }

  /** Диск могли вже підʼєднати; якщо ні — людина обирає теку знову. */
  async restoreAccessWithGesture(): Promise<boolean> {
    if ((await this.tryRestoreAccess()) === "granted") return true;
    return this.requestAccess();
  }

  pendingRootName(): string {
    return this.missingRoot?.split(/[/\\]/).pop() ?? "";
  }

  getRootName(): string {
    if (this.isCustomPath && this.customRoot) {
      return this.customRoot.split(/[/\\]/).pop() || this.customRoot;
    }
    return "Documents/HotPaste";
  }

  /**
   * Показати теку вкладки у провіднику.
   *
   * ЧЕРЕЗ КОМАНДУ `reveal_in_project`, а не через плагін оболонки. Доти тут
   * було два шляхи, і кожен вимагав дозволу, ширшого за потребу:
   *
   *  * `Command.create('explorer', [fullPath])` — у можливостях це
   *    `shell:allow-execute` з аргументом `.+`, тобто «запустити explorer із
   *    будь-чим». `explorer` радо запускає передане, якщо це програма;
   *  * запасний `open('file:///…')` — схема `file:` в `shell:allow-open`,
   *    тобто те саме коротшим шляхом.
   *
   * Потреба ж вузька: показати теку, яка завжди лежить у
   * `Документи/HotPaste`. Тепер межу перевіряє Rust за файловою системою, а
   * обидва широкі дозволи прибрані з можливостей.
   *
   * Запасного шляху немає навмисно: обидва колишні вели в те саме місце
   * тією самою командою, тож другий не лікував нічого — він лише робив
   * відмову тихішою.
   */
  async openExplorer(pathStr: string): Promise<void> {
    try {
      const fullPath = await this.resolvePath(pathStr);
      await invoke("reveal_in_project", { path: fullPath });
    } catch (err) {
      logService.error("TauriFS", `Failed to reveal in explorer: ${err}`);
    }
  }

  async readDirectory(): Promise<Tab[]> {
    const { fs } = await this.getApi();
    const rootPath = await this.resolvePath("__root__");
    const entries = await fs.readDir(rootPath);

    const tabs: Tab[] = [];
    const rootFiles: Card[] = [];
    const rootUnreadable: string[] = [];
    const rootConfig = await this.readConfigOrEmpty("__root__");

    for (const entry of entries) {
      const name = entry.name || "";
      if (entry.isDirectory) {
        if (isServiceFolder(name)) continue;
        const config = await this.readConfigOrEmpty(name);
        const rootTabMeta = rootConfig.tabs?.[name] || {};
        const found: FolderContents = {
          subfolders: [],
          unreadable: [],
          foreign: false,
        };
        const cards = await this.readCardsFromDirectoryRecursive(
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
      } else if (entry.isFile) {
        const ext = this.getExtension(name);
        const SUPPORTED_EXTENSIONS = [".txt", ".md"];
        if (SUPPORTED_EXTENSIONS.includes(ext) && name !== CONFIG_FILENAME) {
          const read = await this.readCardFile(`__root__/${name}`);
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

  private async readCardsFromDirectoryRecursive(
    tabDir: string,
    currentSubDir: string,
    config: HotPasteConfig,
    found: FolderContents,
  ): Promise<Card[]> {
    const { fs } = await this.getApi();
    const relativePath = currentSubDir ? `${tabDir}/${currentSubDir}` : tabDir;
    const fullDirPath = await this.resolvePath(relativePath);
    const cards: Card[] = [];
    const entries = await fs.readDir(fullDirPath).catch((err) => {
      logService.error("TauriFS", `Unreadable folder: ${relativePath}`, err);
      found.unreadable.push(currentSubDir);
      return [];
    });

    for (const entry of entries) {
      const entryName = entry.name || "";
      if (entry.isFile) {
        const ext = this.getExtension(entryName);
        const SUPPORTED_EXTENSIONS = [".txt", ".md"];
        if (
          SUPPORTED_EXTENSIONS.includes(ext) &&
          entryName !== CONFIG_FILENAME
        ) {
          const relativeFilePath = currentSubDir
            ? `${currentSubDir}/${entryName}`
            : entryName;
          const fullRelativePath = `${tabDir}/${relativeFilePath}`;

          const read = await this.readCardFile(fullRelativePath);
          if (!read) {
            found.unreadable.push(relativeFilePath);
            continue;
          }
          const cardConfig = config.cards?.[relativeFilePath] || {};

          cards.push({
            id: fullRelativePath,
            name: cardConfig.displayName || this.cleanName(entryName),
            displayName: cardConfig.displayName || null,
            hotkey: cardConfig.hotkey || "",
            isCustomHotkey: cardConfig.hotkey !== undefined,
            filePath: fullRelativePath,
            fileName: entryName,
            extension: ext,
            subfolder: currentSubDir || null,
            icon: cardConfig.icon || null,
            color: cardConfig.color || null,
            borderColor: cardConfig.borderColor || null,
            strikethrough: cardConfig.strikethrough || [],
            ...read,
          });
        } else if (entryName !== CONFIG_FILENAME) {
          found.foreign = true;
        }
      } else if (isServiceFolder(entryName)) {
        found.foreign = true;
      } else if (entry.isDirectory) {
        const subDir = currentSubDir
          ? `${currentSubDir}/${entryName}`
          : entryName;
        found.subfolders.push(subDir);
        const subCards = await this.readCardsFromDirectoryRecursive(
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
  private async readCardFile(pathStr: string): Promise<CardFile | null> {
    try {
      const text = decodeForCard(await this.readBytes(pathStr));
      return { ...text, ...(await this.stat(pathStr)) };
    } catch (err) {
      logService.error("TauriFS", `Unreadable file: ${pathStr}`, err);
      return null;
    }
  }

  async readFile(path: string): Promise<string> {
    return decodeStrict(await this.readBytes(path), splitPath(path).name);
  }

  async readFileAsBlob(pathStr: string): Promise<Blob> {
    const { fs } = await this.getApi();
    const fullPath = await this.resolvePath(pathStr);
    const bytes = await fs.readFile(fullPath);

    const ext = pathStr.split(".").pop()?.toLowerCase();
    const mime =
      ext === "ico"
        ? "image/x-icon"
        : ext === "svg"
          ? "image/svg+xml"
          : ext === "jpg" || ext === "jpeg"
            ? "image/jpeg"
            : ext === "gif"
              ? "image/gif"
              : "image/png";

    return new Blob([bytes], { type: mime });
  }

  async writeFile(
    pathStr: string,
    content: string | Uint8Array<ArrayBuffer>,
  ): Promise<void> {
    const { fs } = await this.getApi();
    const fullPath = await this.resolvePath(pathStr);
    let data: Uint8Array;
    if (typeof content === "string") {
      const encoder = new TextEncoder();
      data = encoder.encode(content);
    } else {
      data = content;
    }
    await fs.writeFile(fullPath, data);
  }

  async stat(pathStr: string): Promise<FileStamp> {
    const { fs } = await this.getApi();
    const { size, mtime } = await fs.stat(await this.resolvePath(pathStr));
    return { size, lastModified: mtime?.getTime() ?? 0 };
  }

  async exists(pathStr: string): Promise<boolean> {
    const { fs } = await this.getApi();
    return fs.exists(await this.resolvePath(pathStr));
  }

  async deleteFile(pathStr: string, permanent = false): Promise<void> {
    await this.remove(pathStr, permanent);
  }

  private async remove(pathStr: string, permanent: boolean): Promise<void> {
    const { fs } = await this.getApi();
    const fullPath = await this.resolvePath(pathStr);
    if (permanent) {
      await fs.remove(fullPath, { recursive: true });
      return;
    }
    try {
      await invoke("move_to_trash", { path: fullPath });
    } catch (error) {
      if (error === "no-trash") throw new NoTrashError();
      throw error;
    }
  }

  async renameFile(pathStr: string, newName: string): Promise<void> {
    const { fs } = await this.getApi();
    const { dir, name } = splitPath(pathStr);
    await assertNameFree(this, dir, name, newName);
    await fs.rename(
      await this.resolvePath(pathStr),
      await this.resolveIn(dir, newName),
    );
  }

  private async resolveIn(dir: string, name: string): Promise<string> {
    const { path } = await this.getApi();
    return path.join(await this.resolvePath(dir), name);
  }

  async createDirectory(name: string): Promise<void> {
    const { fs } = await this.getApi();
    const fullPath = await this.resolvePath(name);
    await fs.mkdir(fullPath, { recursive: true });
  }

  async deleteDirectory(pathStr: string, permanent = false): Promise<void> {
    await this.remove(pathStr, permanent);
  }

  async renameDirectory(oldPathStr: string, newName: string): Promise<void> {
    await this.renameFile(oldPathStr, newName);
  }

  async copyFile(
    pathStr: string,
    newName: string,
    targetDir = splitPath(pathStr).dir,
  ): Promise<string> {
    const { fs } = await this.getApi();
    const name = await freeName(this, targetDir, newName);
    await fs.copyFile(
      await this.resolvePath(pathStr),
      await this.resolveIn(targetDir, name),
    );
    return name;
  }

  async moveFile(pathStr: string, targetDir: string): Promise<string> {
    const { fs } = await this.getApi();
    const name = await freeName(this, targetDir, splitPath(pathStr).name);
    await fs.rename(
      await this.resolvePath(pathStr),
      await this.resolveIn(targetDir, name),
    );
    return name;
  }

  async readConfig(tabPath: string): Promise<HotPasteConfig> {
    return readConfigFile(this, tabPath);
  }

  /** Для показу: одна зіпсована вкладка не ховає решти. Писати з цього не можна. */
  private async readConfigOrEmpty(tabPath: string): Promise<HotPasteConfig> {
    return this.readConfig(tabPath).catch(() => ({ tab: {}, cards: {} }));
  }

  /** Через тимчасовий файл: обірваний запис не лишає половини налаштувань. */
  async writeConfig(tabPath: string, config: HotPasteConfig): Promise<void> {
    const { fs } = await this.getApi();
    const target = configPath(tabPath);
    await this.writeFile(`${target}.tmp`, JSON.stringify(config, null, 2));
    await fs.rename(
      await this.resolvePath(`${target}.tmp`),
      await this.resolvePath(target),
    );
  }

  private async readBytes(pathStr: string) {
    const { fs } = await this.getApi();
    return fs.readFile(await this.resolvePath(pathStr));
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

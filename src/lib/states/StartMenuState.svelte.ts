import { logService } from "../services/logService.svelte";
import { storage } from "../services/storage";
import type { ShortcutInfo } from "../types";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-shell";
import { uiState } from "../stores/uiState.svelte";
import { isTauri as isTauriRuntime } from "../utils/runtime";

/**
 * Start Menu State — Manages virtual keyboard assignments and program launching.
 */
class StartMenuState {
  /** Mapping of physical key codes to shortcut info */
  assignments = $state<Record<string, ShortcutInfo>>({});

  /** List of available .lnk files in Documents/HotPaste/start */
  availableShortcuts = $state<ShortcutInfo[]>([]);

  /** List of currently running processes */
  runningProcesses = $state<ShortcutInfo[]>([]);

  /** List of system start menu shortcuts */
  systemShortcuts = $state<ShortcutInfo[]>([]);

  constructor() {
    this.loadAssignments();
  }

  private loadAssignments() {
    const stored = storage.get("hotpaste-start-assignments");
    if (stored) {
      try {
        const parsed: unknown = JSON.parse(stored);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return;
        }
        const record = parsed as Record<string, unknown>;
        // Migration: if it's old format (string), convert to ShortcutInfo
        for (const key in record) {
          const val = record[key];
          if (typeof val === "string") {
            record[key] = {
              name: val.split(".")[0],
              path: val,
              type: "local",
            };
          } else if (!val || typeof val !== "object") {
            delete record[key];
          }
        }
        this.assignments = record as Record<string, ShortcutInfo>;
      } catch (err) {
        logService.error("startMenu", "Failed to parse assignments", err);
      }
    }
  }

  private saveAssignments() {
    storage.set("hotpaste-start-assignments", JSON.stringify(this.assignments));
  }

  async refreshShortcuts() {
    const isTauri = isTauriRuntime();
    if (!isTauri) return;

    try {
      logService.info("startMenu", "Fetching shortcut metadata...");

      // 1. Fetch metadata only (very fast)
      const local = await invoke<ShortcutInfo[]>("get_local_shortcuts");
      this.availableShortcuts = local.map((s) => ({ ...s, type: "local" }));

      const running = await invoke<ShortcutInfo[]>("get_running_processes");
      this.runningProcesses = running.map((s) => ({ ...s, type: "running" }));

      const system = await invoke<ShortcutInfo[]>("get_system_shortcuts");
      this.systemShortcuts = system.map((s) => ({ ...s, type: "system" }));

      logService.info(
        "startMenu",
        `Metadata loaded: ${local.length} local, ${running.length} running, ${system.length} system`,
      );

      // 2. Fetch icons for assignments first (highest priority)
      this.loadAssignmentIcons();
    } catch (err) {
      logService.error("startMenu", "Failed to refresh shortcuts", err);
    }
  }

  /**
   * Call this when a category becomes active to load its icons
   */
  async loadIconsForCategory(category: "local" | "running" | "system") {
    const list =
      category === "local"
        ? this.availableShortcuts
        : category === "running"
          ? this.runningProcesses
          : this.systemShortcuts;

    await this.loadIconsForList(list);
  }

  private isUriLike(path: string): boolean {
    const isProtocol =
      path.startsWith("ms-settings:") ||
      path.startsWith("ms-windows-store:") ||
      path.startsWith("http://") ||
      path.startsWith("https://") ||
      path.startsWith("mailto:") ||
      path.startsWith("tel:");
    return (
      isProtocol ||
      (path.includes(":") &&
        !path.includes("\\") &&
        !path.includes("/") &&
        !path.includes(" "))
    );
  }

  private async loadAssignmentIcons() {
    if (!isTauriRuntime()) return;
    const pendingEntries = Object.entries(this.assignments).filter(([, a]) => {
      if (!a || typeof a.path !== "string" || a.icon) return false;
      return !this.isUriLike(a.path);
    });

    if (pendingEntries.length === 0) return;

    const pathsToFetch = [...new Set(pendingEntries.map(([, a]) => a.path))];

    logService.debug(
      "startMenu",
      `Loading icons for ${pathsToFetch.length} assignments in batch`,
    );

    try {
      const results = await invoke<[string, string][]>(
        "get_shortcut_icons_batch",
        { paths: pathsToFetch },
      );
      const iconMap = new Map(results.filter(([, b64]) => b64.length > 0));

      for (const [key, assignment] of pendingEntries) {
        const icon = iconMap.get(assignment.path);
        const current = this.assignments[key];
        if (
          icon &&
          current &&
          current.path === assignment.path &&
          !current.icon
        ) {
          current.icon = icon;
        }
      }
    } catch (err) {
      logService.error(
        "startMenu",
        "Batch icon load failed for assignments",
        err,
      );
    }
  }

  private async loadIconsForList(list: ShortcutInfo[]) {
    if (list.length === 0) return;

    const category = list[0].type || "unknown";

    // Check if we already have icons for most items
    const itemsToFetch = list.filter((item) => !item.icon);
    if (itemsToFetch.length === 0) return;

    logService.debug(
      "startMenu",
      `Loading icons for ${category} (${itemsToFetch.length} items remaining)`,
    );

    // Batch icon extraction so PowerShell compiles JumboIcon once per chunk
    const CHUNK_SIZE = 10;
    for (let i = 0; i < itemsToFetch.length; i += CHUNK_SIZE) {
      const chunk = itemsToFetch.slice(i, i + CHUNK_SIZE);
      const paths = chunk.map((item) => item.path);

      logService.debug(
        "startMenu",
        `Sending ${paths.length} paths to backend for icons`,
        paths,
      );

      try {
        const results = await invoke<[string, string][]>(
          "get_shortcut_icons_batch",
          { paths },
        );

        const iconMap = new Map(results.filter(([, b64]) => b64.length > 0));

        for (const item of chunk) {
          const icon = iconMap.get(item.path);
          if (icon) {
            item.icon = icon;
          }
        }
      } catch (err) {
        logService.error(
          "startMenu",
          `Batch icon load failed for chunk in ${category}`,
          err,
        );
      }
    }

    logService.info("startMenu", `Finished loading icons for ${category}`);
  }

  assignKey(keyCode: string, shortcut: ShortcutInfo | "none") {
    if (shortcut === "none") {
      delete this.assignments[keyCode];
    } else {
      this.assignments[keyCode] = shortcut;
    }
    this.saveAssignments();
  }

  setAssignments(newAssignments: Record<string, ShortcutInfo>) {
    this.assignments = { ...newAssignments };
    this.loadAssignmentIcons();
  }

  async launchKey(keyCode: string) {
    const shortcut = this.assignments[keyCode];
    if (!shortcut) return;

    try {
      // Strictly define what goes to shell.open (standard web protocols ONLY)
      const isWebUrl =
        shortcut.path.startsWith("http://") ||
        shortcut.path.startsWith("https://") ||
        shortcut.path.startsWith("mailto:") ||
        shortcut.path.startsWith("tel:");

      // Detect if it's any other URI/protocol (e.g. ms-settings:)
      const isOtherUri =
        !isWebUrl &&
        shortcut.path.includes(":") &&
        !shortcut.path.includes("\\") &&
        !shortcut.path.includes("/") &&
        !shortcut.path.includes(" ");

      if (isWebUrl) {
        await open(shortcut.path);
      } else if (isOtherUri) {
        // Схеми на кшталт ms-settings: йдуть у наш обробник, бо перелік
        // дозволених схем живе там (ALLOWED_URI_SCHEMES у lib.rs), а не
        // в регулярці плагіна shell.
        await invoke("launch_program_by_path", { path: shortcut.path });
      } else if (shortcut.type === "local") {
        await invoke("launch_start_program", { name: shortcut.path });
      } else {
        // This covers 'commands', 'running', 'system' types
        await invoke("launch_program_by_path", { path: shortcut.path });
      }
      logService.log("startMenu", `Launched: ${shortcut.name}`);
    } catch (err) {
      /*
       * ВІДМОВА ПОКАЗУЄТЬСЯ ЛЮДИНІ, а не лише лягає в журнал.
       *
       * Доти цей `catch` лише писав рядок, і це було терпимо, поки
       * запустити можна було майже все. Тепер обробник свідомо відмовляє
       * у двох випадках — схема не з переліку, і рядок, який не є ні
       * наявним файлом, ні посиланням, — і обидва означають «ярлик, який
       * раніше працював, більше не працює». Мовчазна відмова тут
       * виглядала б як зламаний застосунок.
       *
       * Текст відмови приходить із Rust і називає причину; ярлик —
       * звідси, бо там його назви немає.
       */
      const reason =
        typeof err === "string" ? err : String((err as Error)?.message ?? err);
      logService.error("startMenu", `Failed to launch ${shortcut.name}`, err);
      uiState.showToast(`«${shortcut.name}»: ${reason}`, "error");
    }
  }
}

export const startMenuState = new StartMenuState();

/**
 * Launcher State — Manages live runtime status, logs, and actions for launcher tabs.
 *
 * Uses Tauri IPC (`launcher_*` commands) in desktop mode.
 * On Web/PWA, actions gracefully stay disabled with a clear notice.
 */

import { invoke } from "@tauri-apps/api/core";
import { logService } from "../services/logService.svelte";
import { uiState } from "./uiState.svelte";
import { isTauri as isTauriRuntime } from "../utils/runtime";
import type { LauncherEntry, LauncherRuntimeStatus } from "../types";

const DEFAULT_STOPPED = (entry: LauncherEntry): LauncherRuntimeStatus => ({
  id: entry.id,
  status: "stopped",
  pid: null,
  port: entry.port ?? null,
  url: entry.url ?? (entry.port ? `http://localhost:${entry.port}` : null),
  usingAlt: false,
  managed: false,
  lastError: null,
  startedAt: null,
  exitCode: null,
  logCount: 0,
});

class LauncherState {
  statuses = $state<Record<string, LauncherRuntimeStatus>>({});
  /** Auto-discovered or explicit image data URLs keyed by launcher id */
  icons = $state<Record<string, string>>({});
  /** Per-entry selected mode toggle: false = primary (dev), true = altMode (preview) */
  selectedAlt = $state<Record<string, boolean>>({});
  busy = $state<Record<string, boolean>>({});
  building = $state<Record<string, boolean>>({});

  /** Active log viewer */
  logEntry = $state<LauncherEntry | null>(null);
  logLines = $state<string[]>([]);
  logLoading = $state(false);

  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private isPolling = false;
  private loadedIconsKey = "";

  async loadIcons(entries: LauncherEntry[], force = false): Promise<void> {
    if (!isTauriRuntime() || entries.length === 0) return;
    const key = entries
      .map(
        (e) => `${e.id}:${e.cwd ?? ""}:${e.scriptPath ?? ""}:${e.icon ?? ""}`,
      )
      .join("|");
    if (!force && key === this.loadedIconsKey) return;
    this.loadedIconsKey = key;
    try {
      const map = await invoke<Record<string, string>>("launcher_get_icons", {
        entries,
      });
      this.icons = map;
    } catch (err) {
      logService.error("launcher", "Failed to load launcher icons", err);
    }
  }

  getStatus(entry: LauncherEntry): LauncherRuntimeStatus {
    return this.statuses[entry.id] ?? DEFAULT_STOPPED(entry);
  }

  isUsingAlt(entry: LauncherEntry): boolean {
    const st = this.statuses[entry.id];
    if (
      st &&
      (st.status === "running" ||
        st.status === "starting" ||
        st.status === "external")
    ) {
      return st.usingAlt;
    }
    return Boolean(this.selectedAlt[entry.id]);
  }

  setMode(entry: LauncherEntry, useAlt: boolean): void {
    if (!entry.altMode) return;
    this.selectedAlt = { ...this.selectedAlt, [entry.id]: useAlt };
  }

  effectivePort(entry: LauncherEntry): number | null {
    const useAlt = this.isUsingAlt(entry);
    if (useAlt && entry.altMode) return entry.altMode.port ?? null;
    return entry.port ?? null;
  }

  effectiveUrl(entry: LauncherEntry): string | null {
    const useAlt = this.isUsingAlt(entry);
    if (useAlt && entry.altMode) {
      return (
        entry.altMode.url ??
        (entry.altMode.port ? `http://localhost:${entry.altMode.port}` : null)
      );
    }
    return entry.url ?? (entry.port ? `http://localhost:${entry.port}` : null);
  }

  async refreshStatuses(entries: LauncherEntry[]): Promise<void> {
    if (!isTauriRuntime() || entries.length === 0 || this.isPolling) return;
    this.isPolling = true;
    try {
      const list = await invoke<LauncherRuntimeStatus[]>(
        "launcher_get_statuses",
        { entries },
      );
      const next: Record<string, LauncherRuntimeStatus> = { ...this.statuses };
      for (const item of list) {
        next[item.id] = item;
      }
      this.statuses = next;
    } catch (err) {
      logService.error("launcher", "Failed to fetch launcher statuses", err);
    } finally {
      this.isPolling = false;
    }
  }

  startPolling(getEntries: () => LauncherEntry[], intervalMs = 2500): void {
    this.stopPolling();
    if (!isTauriRuntime()) return;
    const initial = getEntries();
    void this.refreshStatuses(initial);
    void this.loadIcons(initial);
    this.pollTimer = setInterval(() => {
      if (document.visibilityState === "visible") {
        void this.refreshStatuses(getEntries());
        if (this.logEntry) {
          void this.refreshLogs(this.logEntry.id);
        }
      }
    }, intervalMs);
  }

  stopPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  async start(entry: LauncherEntry): Promise<void> {
    if (!isTauriRuntime()) {
      uiState.showToast("Запуск доступний лише у десктопному HotPaste", "info");
      return;
    }
    const useAlt = Boolean(entry.altMode && this.selectedAlt[entry.id]);
    this.busy = { ...this.busy, [entry.id]: true };
    try {
      const status = await invoke<LauncherRuntimeStatus>("launcher_start", {
        entry,
        useAlt,
      });
      this.statuses = { ...this.statuses, [entry.id]: status };
      uiState.showToast(
        `Запускаю «${entry.name}»${useAlt ? ` (${entry.altMode?.label ?? "alt"})` : ""}…`,
        "info",
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.statuses = {
        ...this.statuses,
        [entry.id]: {
          ...this.getStatus(entry),
          status: "error",
          lastError: msg,
        },
      };
      uiState.showToast(
        `Не вдалося запустити «${entry.name}»: ${msg}`,
        "error",
      );
    } finally {
      this.busy = { ...this.busy, [entry.id]: false };
    }
  }

  async stop(entry: LauncherEntry, killExternal = false): Promise<void> {
    if (!isTauriRuntime()) return;
    const st = this.getStatus(entry);
    if (st.status === "external" && !killExternal) {
      uiState.openActionConfirmation({
        title: `Зупинити зовнішній процес?`,
        message: `«${entry.name}» запущено поза HotPaste (порт ${st.port ?? "—"}, PID ${st.pid ?? "?"}). Зупинити його?`,
        total: 1,
        onConfirm: () => {
          void this.stop(entry, true);
        },
      });
      return;
    }

    this.busy = { ...this.busy, [entry.id]: true };
    try {
      const next = await invoke<LauncherRuntimeStatus>("launcher_stop", {
        id: entry.id,
        port: st.port ?? this.effectivePort(entry),
        killExternal,
      });
      this.statuses = { ...this.statuses, [entry.id]: next };
      uiState.showToast(`«${entry.name}» зупинено`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      uiState.showToast(`Помилка зупинки «${entry.name}»: ${msg}`, "error");
    } finally {
      this.busy = { ...this.busy, [entry.id]: false };
    }
  }

  async build(entry: LauncherEntry): Promise<void> {
    if (!isTauriRuntime()) {
      uiState.showToast("Збірка доступна лише у десктопному HotPaste", "info");
      return;
    }
    this.building = { ...this.building, [entry.id]: true };
    this.busy = { ...this.busy, [entry.id]: true };
    uiState.showToast(`Збираю «${entry.name}» (npm run build)…`, "info");
    try {
      const next = await invoke<LauncherRuntimeStatus>("launcher_build", {
        entry,
      });
      this.statuses = { ...this.statuses, [entry.id]: next };
      uiState.showToast(`«${entry.name}» успішно зібрано`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.statuses = {
        ...this.statuses,
        [entry.id]: {
          ...this.getStatus(entry),
          status: "error",
          lastError: msg,
        },
      };
      uiState.showToast(`Помилка збірки «${entry.name}»: ${msg}`, "error");
    } finally {
      this.building = { ...this.building, [entry.id]: false };
      this.busy = { ...this.busy, [entry.id]: false };
    }
  }

  async openUrl(entry: LauncherEntry): Promise<void> {
    const st = this.getStatus(entry);
    const url = st.url ?? this.effectiveUrl(entry);
    if (!url) {
      uiState.showToast(`Для «${entry.name}» не вказано URL або порт`, "info");
      return;
    }
    if (!isTauriRuntime()) {
      window.open(url, "_blank", "noopener,noreferrer");
      return;
    }
    try {
      await invoke("launcher_open_url", { url });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      uiState.showToast(`Не вдалося відкрити URL: ${msg}`, "error");
    }
  }

  async copyUrl(entry: LauncherEntry): Promise<void> {
    const st = this.getStatus(entry);
    const url = st.url ?? this.effectiveUrl(entry);
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      uiState.showToast(`Скопійовано: ${url}`);
    } catch {
      uiState.showToast("Не вдалося скопіювати URL", "error");
    }
  }

  async openFolder(entry: LauncherEntry): Promise<void> {
    if (!isTauriRuntime()) return;
    const dir =
      entry.cwd ||
      (entry.scriptPath ? entry.scriptPath.replace(/[\\/][^\\/]+$/, "") : null);
    if (!dir) return;
    try {
      await invoke("launcher_open_folder", { path: dir });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      uiState.showToast(`Не вдалося відкрити папку: ${msg}`, "error");
    }
  }

  async openVscode(entry: LauncherEntry): Promise<void> {
    if (!isTauriRuntime()) return;
    const dir =
      entry.cwd ||
      (entry.scriptPath ? entry.scriptPath.replace(/[\\/][^\\/]+$/, "") : null);
    if (!dir) return;
    try {
      await invoke("launcher_open_vscode", { path: dir });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      uiState.showToast(`Не вдалося відкрити VS Code: ${msg}`, "error");
    }
  }

  async openLogs(entry: LauncherEntry): Promise<void> {
    this.logEntry = entry;
    await this.refreshLogs(entry.id);
  }

  closeLogs(): void {
    this.logEntry = null;
    this.logLines = [];
  }

  async refreshLogs(id: string): Promise<void> {
    if (!isTauriRuntime()) return;
    this.logLoading = true;
    try {
      this.logLines = await invoke<string[]>("launcher_get_logs", { id });
    } catch (err) {
      logService.error("launcher", "Failed to read logs", err);
    } finally {
      this.logLoading = false;
    }
  }

  async clearLogs(id: string): Promise<void> {
    if (!isTauriRuntime()) return;
    try {
      await invoke("launcher_clear_logs", { id });
      this.logLines = [];
    } catch (err) {
      logService.error("launcher", "Failed to clear logs", err);
    }
  }

  async startGodot(entry: LauncherEntry, isGame: boolean): Promise<void> {
    if (!isTauriRuntime()) {
      uiState.showToast("Запуск доступний лише у десктопному HotPaste", "info");
      return;
    }
    const busyKey = `${entry.id}::${isGame ? "game" : "editor"}`;
    this.busy = { ...this.busy, [busyKey]: true };
    try {
      const status = await invoke<LauncherRuntimeStatus>("launcher_start", {
        entry,
        useAlt: isGame,
      });
      this.statuses = { ...this.statuses, [entry.id]: status };
      uiState.showToast(
        isGame
          ? `Запускаю гру «${entry.name}»…`
          : `Відкриваю «${entry.name}» у Godot…`,
        "info",
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.statuses = {
        ...this.statuses,
        [entry.id]: {
          ...this.getStatus(entry),
          status: "error",
          lastError: msg,
        },
      };
      uiState.showToast(
        `Не вдалося запустити «${entry.name}»: ${msg}`,
        "error",
      );
    } finally {
      this.busy = { ...this.busy, [busyKey]: false };
    }
  }

  async stopGodot(
    entry: LauncherEntry,
    isGame: boolean,
    allEntries: LauncherEntry[],
  ): Promise<void> {
    if (!isTauriRuntime()) return;
    const runtimeId = `${entry.id}::${isGame ? "game" : "editor"}`;
    this.busy = { ...this.busy, [runtimeId]: true };
    try {
      await invoke<LauncherRuntimeStatus>("launcher_stop", {
        id: runtimeId,
        port: null,
        killExternal: false,
      });
      await this.refreshStatuses(allEntries);
      uiState.showToast(
        isGame
          ? `Гру «${entry.name}» зупинено`
          : `Редактор «${entry.name}» закрито`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      uiState.showToast(`Помилка зупинки «${entry.name}»: ${msg}`, "error");
    } finally {
      this.busy = { ...this.busy, [runtimeId]: false };
    }
  }

  async parseCmdFile(path: string): Promise<LauncherEntry> {
    return await invoke<LauncherEntry>("launcher_parse_cmd", { path });
  }

  async parseGodotProject(path: string): Promise<LauncherEntry> {
    return await invoke<LauncherEntry>("launcher_parse_godot", { path });
  }

  async importLaunchJson(path: string): Promise<LauncherEntry[]> {
    return await invoke<LauncherEntry[]>("launcher_import_launch_json", {
      path,
    });
  }
}

export const launcherState = new LauncherState();

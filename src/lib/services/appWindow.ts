import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "../utils/runtime";
import { logService } from "./logService.svelte";

/** Ховає вікно застосунку. У браузері ховати нічого: вкладка — не наше вікно. */
export async function hideAppWindow(): Promise<void> {
  if (!isTauri()) return;
  try {
    await invoke("hide_window");
  } catch (err) {
    logService.error("app", "Failed to hide window via command", err);
    try {
      await getCurrentWindow().hide();
    } catch (innerErr) {
      logService.error("app", "Failed to hide window via JS API", innerErr);
    }
  }
}

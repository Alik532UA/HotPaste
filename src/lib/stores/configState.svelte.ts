/**
 * Config State — Manages global application configuration (persisted to localStorage).
 */

import { DEFAULT_CONFIG, type AppConfig } from "../types";
import { storage } from "../services/storage";
import { restoreConfig } from "../utils/fontMigration";
import { getWinVK } from "../utils/keyboardLayout";
import { hotkeyProblem } from "../utils/globalHotkey";
import { invoke } from "@tauri-apps/api/core";
import { logService } from "../services/logService.svelte";
import { isTauri } from "../utils/runtime";

const config = $state<AppConfig>(loadConfig());

export const configState = {
  get config() {
    return config;
  },

  setScale(scale: number) {
    config.scale = scale;
    saveConfig();
  },

  setDefaultModeSnippets(mode: "full" | "minimal") {
    config.defaultModeSnippets = mode;
    saveConfig();
  },

  setDefaultModeKeyboard(mode: "full" | "minimal") {
    config.defaultModeKeyboard = mode;
    saveConfig();
  },

  setToggleModeHotkey(mode: "space_f11" | "space" | "f11") {
    config.toggleModeHotkey = mode;
    saveConfig();
  },

  async setAutostartEnabled(enabled: boolean): Promise<boolean> {
    const prev = config.autostartEnabled;
    config.autostartEnabled = enabled;
    saveConfig();
    if (import.meta.env.DEV || !isTauri()) return true;
    try {
      const { enable, disable, isEnabled } =
        await import("@tauri-apps/plugin-autostart");
      if (enabled) {
        if (!(await isEnabled())) await enable();
      } else {
        if (await isEnabled()) await disable();
      }
      return true;
    } catch (e) {
      config.autostartEnabled = prev;
      saveConfig();
      logService.error("Config", `Failed to set autostart: ${e}`);
      return false;
    }
  },

  /**
   * Ставить клавішу виклику. `false` — не вийшло, і діє попередня: гак міняє
   * її лише тоді, коли нова вже стоїть, а налаштування пишуться після нього.
   */
  async setTriggerKey(key: string): Promise<boolean> {
    if (hotkeyProblem(key) || !(await registerTriggerKey(key))) return false;
    config.triggerKey = key;
    saveConfig();
    return true;
  },

  /**
   * Ставить збережену клавішу на старті; Win застосунок уже поставив сам.
   *
   * `reset` — збережено те, чого обрати не можна: доти налаштування мовчки
   * приймали саму літеру, і вона переставала друкуватися в усіх програмах.
   */
  async syncTriggerKey(): Promise<"ok" | "reset" | "failed"> {
    const key = config.triggerKey;
    if (key === DEFAULT_CONFIG.triggerKey) return "ok";
    if (hotkeyProblem(key)) {
      config.triggerKey = DEFAULT_CONFIG.triggerKey;
      saveConfig();
      return "reset";
    }
    return (await registerTriggerKey(key)) ? "ok" : "failed";
  },

  setFontFamily(font: string) {
    config.fontFamily = font;
    saveConfig();
  },

  setFontMd(font: string) {
    config.fontMd = font;
    saveConfig();
  },

  setFontTxt(font: string) {
    config.fontTxt = font;
    saveConfig();
  },

  setFontHotkey(font: string) {
    config.fontHotkey = font;
    saveConfig();
  },
};

let lastRegistration: Promise<unknown> = Promise.resolve();

/** По черзі: дві швидкі зміни не сміють закінчитися першою з них. */
async function registerTriggerKey(key: string): Promise<boolean> {
  const { vk, ctrl, alt, shift } = getWinVK(key);
  const registration = lastRegistration.then(() =>
    invoke("restart_hook_worker_tauri", {
      vkCode: vk,
      useCtrl: ctrl,
      useAlt: alt,
      useShift: shift,
    }),
  );
  lastRegistration = registration.catch(() => {});
  try {
    await registration;
    return true;
  } catch (e) {
    logService.error("Config", `Failed to restart hook worker: ${e}`);
    return false;
  }
}

function loadConfig(): AppConfig {
  try {
    const stored = storage.get("hotpaste-config");
    if (stored) {
      return restoreConfig(JSON.parse(stored));
    }
  } catch {
    // ignore parse errors
  }
  return { ...DEFAULT_CONFIG };
}

function saveConfig(): void {
  try {
    storage.set("hotpaste-config", JSON.stringify(config));
  } catch {
    // ignore storage errors
  }
}

import { versionStore } from "../stores/versionStore.svelte";
import { storage } from "./storage";
import { sessionStore } from "./sessionStore";
import { logService } from "./logService.svelte";
import { checkDesktopUpdate } from "./desktopUpdate";
import { STORAGE_PREFIX } from "./storagePrefix";

const VERSION_URL = "./app-version.json";
const LOCAL_V_KEY = "hp_version_current";
const REFUSED_V_KEY = "hp_version_refused";
const REFUSED_AT_KEY = "hp_version_refused_at";
const COOLDOWN = 5 * 24 * 60 * 60 * 1000; // 5 днів

function getRunningVersion(): string {
  return typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "0.0.0";
}

/** Порівняння версій (повертає true, якщо v1 > v2) */
function isNewer(v1: string, v2: string): boolean {
  if (typeof v1 !== "string" || typeof v2 !== "string") return false;
  const parse = (v: string) =>
    v
      .replace(/^v/i, "")
      .split("-")[0]
      .split(".")
      .map((part) => {
        const n = parseInt(part, 10);
        return Number.isFinite(n) ? n : 0;
      });
  const p1 = parse(v1);
  const p2 = parse(v2);
  const len = Math.max(p1.length, p2.length, 3);
  for (let i = 0; i < len; i++) {
    const a = p1[i] ?? 0;
    const b = p2[i] ?? 0;
    if (a > b) return true;
    if (a < b) return false;
  }
  return false;
}

function shouldPromptForVersion(targetV: string): boolean {
  const refusedV = storage.get(REFUSED_V_KEY);
  const parsedRefusedAt = parseInt(storage.get(REFUSED_AT_KEY) || "0", 10);
  const refusedAt = Number.isFinite(parsedRefusedAt) ? parsedRefusedAt : 0;
  const now = Date.now();
  const isDifferentVersion = !refusedV || isNewer(targetV, refusedV);
  return isDifferentVersion || now - refusedAt > COOLDOWN;
}

/**
 * Перевірка оновлень та застарілого кешу. Викликається при старті застосунку.
 *
 * ПОРЯДОК ВАЖЛИВИЙ:
 * 1. Спершу питаємо підписаний канал (`desktopUpdate`): лише він уміє
 *    завантажити й поставити новий exe.
 * 2. Якщо каналу в цій збірці немає або він не відповів — перевіряємо, чи
 *    змінилася версія відносно `localV` у localStorage (оновлений exe на диску
 *    або нова вебзбірка). У цьому режимі вікно НЕ пересилає на порожню
 *    сторінку релізів, а пропонує безпечно очистити старий кеш оболонки,
 *    cookies і тимчасові дані сесії.
 */
export async function checkForUpdates() {
  const desktop = await checkDesktopUpdate();

  if (desktop.kind === "ready") {
    versionStore.setPreviousVersion(getRunningVersion());
    versionStore.setVersion(desktop.version);
    versionStore.setInstaller(desktop.install);
    versionStore.setMode("install");
    versionStore.setUpdate(true);
    return;
  }

  // Канал відповів «немає» — перевіряємо все одно, чи не оновився локальний
  // exe (щоб запропонувати очищення старого кешу після оновлення версії).
  versionStore.setInstaller(null);
  await checkVersionFile();
}

/** Перевірка зміни версії відносно збереженого в localStorage значення. */
async function checkVersionFile() {
  const currentRunningV = getRunningVersion();
  const localV = storage.get(LOCAL_V_KEY);

  // Якщо це перший запуск (немає запису), фіксуємо поточну версію без вікна.
  if (!localV) {
    storage.set(LOCAL_V_KEY, currentRunningV);
    return;
  }

  // Випадок 1: застосунок уже оновлено на диску, а в localStorage лишилася
  // попередня версія — варто запропонувати очистити старий кеш оболонки.
  if (isNewer(currentRunningV, localV)) {
    if (shouldPromptForVersion(currentRunningV)) {
      versionStore.setPreviousVersion(localV);
      versionStore.setVersion(currentRunningV);
      versionStore.setMode("cache-cleanup");
      versionStore.setUpdate(true);
    }
    return;
  }

  // Випадок 2: у вебверсії могла вийти новіша збірка (app-version.json).
  try {
    const res = await fetch(`${VERSION_URL}?t=${Date.now()}`, {
      cache: "no-store",
    });
    const { version: serverV } = await res.json();

    if (isNewer(serverV, currentRunningV) && shouldPromptForVersion(serverV)) {
      versionStore.setPreviousVersion(currentRunningV);
      versionStore.setVersion(serverV);
      versionStore.setMode("cache-cleanup");
      versionStore.setUpdate(true);
    }
  } catch (e) {
    logService.error("Version", `Update check failed: ${e}`);
  }
}

/**
 * Застосувати оновлення або очистити старий кеш оболонки.
 *
 * У режимі `install` викликає підписаний інсталятор Tauri.
 * У режимі `cache-cleanup` безпечно прибирає лише кеш оболонки, власного
 * Service Worker, cookies із префіксом застосунку та тимчасову сесію —
 * користувацькі налаштування (`storage`), підключені теки та файли лишаються
 * недоторканими. Після очищення виконує перезавантаження інтерфейсу.
 */
export async function applyUpdateAndDeepClean() {
  try {
    const install = versionStore.installer;
    if (install) {
      await install();
      return;
    }

    if ("caches" in window) {
      const scope = new URL("./", window.location.href).href;
      const keys = await caches.keys();
      const ourKeys = keys.filter(
        (k) => k.startsWith(STORAGE_PREFIX) || k.includes(scope),
      );
      await Promise.all(ourKeys.map((k) => caches.delete(k)));
    }

    // Лише власна реєстрація Service Worker (не зачіпаємо сусідні застосунки).
    if ("serviceWorker" in navigator) {
      const registration = await navigator.serviceWorker.getRegistration();
      await registration?.unregister();
    }

    // Очищаємо лише cookies із префіксом застосунку.
    if (typeof document !== "undefined" && document.cookie) {
      document.cookie.split(";").forEach((c) => {
        const cookieName = c.replace(/^ +/, "").split("=")[0];
        if (cookieName.startsWith(STORAGE_PREFIX)) {
          document.cookie =
            cookieName + "=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/";
        }
      });
    }

    // Очищаємо тимчасові дані сесії (налаштування в localStorage лишаються).
    sessionStore.clear();

    // Фіксуємо поточну запущену версію, щоб після reload вікно не зациклилося.
    storage.set(LOCAL_V_KEY, getRunningVersion());

    versionStore.setUpdate(false);
    window.location.reload();
  } catch (e) {
    logService.error("VersionService", `Cache cleanup failed: ${e}`);
    versionStore.setManualRestart(true);
  }
}

/** Відкласти очищення кешу / оновлення на 5 днів */
export function skipUpdate() {
  storage.set(REFUSED_V_KEY, versionStore.serverVersion);
  storage.set(REFUSED_AT_KEY, Date.now().toString());
  versionStore.setUpdate(false);
}

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STORAGE_PREFIX } from "./storagePrefix";

const mockCheckDesktopUpdate = vi.fn();

vi.mock("./desktopUpdate", () => ({
  checkDesktopUpdate: () => mockCheckDesktopUpdate(),
}));

import { versionStore } from "../stores/versionStore.svelte";
import {
  applyUpdateAndDeepClean,
  checkForUpdates,
  skipUpdate,
} from "./versionService";

function createMemoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k: string) => data.get(k) ?? null,
    key: (i: number) => Array.from(data.keys())[i] ?? null,
    removeItem: (k: string) => {
      data.delete(k);
    },
    setItem: (k: string, v: string) => {
      data.set(k, String(v));
    },
  };
}

describe("versionService (cache-cleanup vs signed installer)", () => {
  let localMem: Storage;
  let sessionMem: Storage;
  let reloadMock: ReturnType<typeof vi.fn>;
  let deletedCaches: string[];
  let unregisterMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.stubGlobal("__APP_VERSION__", "0.1.140");
    localMem = createMemoryStorage();
    sessionMem = createMemoryStorage();
    reloadMock = vi.fn();
    deletedCaches = [];
    unregisterMock = vi.fn().mockResolvedValue(true);

    vi.stubGlobal("localStorage", localMem);
    vi.stubGlobal("sessionStorage", sessionMem);
    vi.stubGlobal("window", {
      localStorage: localMem,
      sessionStorage: sessionMem,
      location: { href: "http://localhost:1420/", reload: reloadMock },
      caches: {
        keys: async () => [
          `${STORAGE_PREFIX}workbox-v1`,
          "other-app-cache",
          "http://localhost:1420/assets",
        ],
        delete: async (k: string) => {
          deletedCaches.push(k);
          return true;
        },
      },
    });
    vi.stubGlobal(
      "caches",
      (window as unknown as { caches: CacheStorage }).caches,
    );
    vi.stubGlobal("navigator", {
      serviceWorker: {
        getRegistration: async () => ({ unregister: unregisterMock }),
      },
    });
    vi.stubGlobal("document", {
      cookie: `${STORAGE_PREFIX}tmp=1; other_cookie=keep`,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        json: async () => ({ version: "0.1.140" }),
      }),
    );

    versionStore.setVersion("0.0.0");
    versionStore.setPreviousVersion(null);
    versionStore.setUpdate(false);
    versionStore.setManualRestart(false);
    versionStore.setMode("cache-cleanup");
    versionStore.setInstaller(null);

    mockCheckDesktopUpdate.mockResolvedValue({
      kind: "unavailable",
      reason: "dev build",
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("відкриває режим очищення кешу, коли запущена версія новіша за localV", async () => {
    localMem.setItem(`${STORAGE_PREFIX}hp_version_current`, "0.1.139");

    await checkForUpdates();

    expect(versionStore.isUpdateAvailable).toBe(true);
    expect(versionStore.mode).toBe("cache-cleanup");
    expect(versionStore.previousVersion).toBe("0.1.139");
    expect(versionStore.serverVersion).toBe("0.1.140");
    expect(versionStore.installer).toBeNull();
  });

  it("не показує вікно, коли запущена версія збігається з localV і serverV", async () => {
    localMem.setItem(`${STORAGE_PREFIX}hp_version_current`, "0.1.140");

    await checkForUpdates();

    expect(versionStore.isUpdateAvailable).toBe(false);
  });

  it("очищає кеш, cookies і sessionStorage, зберігає налаштування та перезавантажує", async () => {
    localMem.setItem(`${STORAGE_PREFIX}hp_version_current`, "0.1.139");
    localMem.setItem(`${STORAGE_PREFIX}theme`, "dark");
    sessionMem.setItem(`${STORAGE_PREFIX}temp_ui`, "stale");
    sessionMem.setItem("other_app_session", "keep");

    versionStore.setVersion("0.1.140");
    versionStore.setUpdate(true);

    await applyUpdateAndDeepClean();

    expect(deletedCaches).toEqual([
      `${STORAGE_PREFIX}workbox-v1`,
      "http://localhost:1420/assets",
    ]);
    expect(unregisterMock).toHaveBeenCalledTimes(1);
    expect(sessionMem.getItem(`${STORAGE_PREFIX}temp_ui`)).toBeNull();
    expect(sessionMem.getItem("other_app_session")).toBe("keep");
    expect(localMem.getItem(`${STORAGE_PREFIX}theme`)).toBe("dark");
    expect(localMem.getItem(`${STORAGE_PREFIX}hp_version_current`)).toBe(
      "0.1.140",
    );
    expect(document.cookie).toContain(`${STORAGE_PREFIX}tmp=`);
    expect(document.cookie).toContain("expires=Thu, 01 Jan 1970");
    expect(versionStore.isUpdateAvailable).toBe(false);
    expect(reloadMock).toHaveBeenCalledTimes(1);
  });

  it("викликає підписаний інсталятор, не чіпаючи кеш і reload", async () => {
    const install = vi.fn().mockResolvedValue(undefined);
    versionStore.setInstaller(install);
    versionStore.setMode("install");

    await applyUpdateAndDeepClean();

    expect(install).toHaveBeenCalledTimes(1);
    expect(deletedCaches).toEqual([]);
    expect(reloadMock).not.toHaveBeenCalled();
  });

  it("skipUpdate відкладає повторне вікно для тієї ж версії", async () => {
    localMem.setItem(`${STORAGE_PREFIX}hp_version_current`, "0.1.139");
    versionStore.setVersion("0.1.140");
    versionStore.setUpdate(true);

    skipUpdate();
    expect(versionStore.isUpdateAvailable).toBe(false);

    await checkForUpdates();
    expect(versionStore.isUpdateAvailable).toBe(false);
  });
});

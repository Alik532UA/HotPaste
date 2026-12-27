import { storage } from "./storage";
import { sessionStore } from "./sessionStore";
import { logService } from "./logService.svelte";
import { DATABASE_NAME, STORAGE_PREFIX } from "./storagePrefix";

export const dataService = {
  /**
   * Clears all local application data, including localStorage, sessionStorage,
   * cookies, Cache Storage, and IndexedDB for the current namespace.
   */
  async clearAllData() {
    storage.clear();
    sessionStore.clear();

    // Clear cookies (only those scoped to this app)
    document.cookie.split(";").forEach((c) => {
      const cookieName = c.replace(/^ +/, "").split("=")[0];
      if (cookieName.startsWith(STORAGE_PREFIX)) {
        document.cookie =
          cookieName + "=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/";
      }
    });

    // Clear Cache Storage (only ours)
    if ("caches" in window) {
      const names = await caches.keys();
      const scope = new URL("./", window.location.href).href;
      const ourCaches = names.filter(
        (name) => name.startsWith(STORAGE_PREFIX) || name.includes(scope),
      );
      await Promise.all(ourCaches.map((name) => caches.delete(name)));
    }

    // Clear IndexedDB (only ours), supporting browsers without indexedDB.databases()
    if ("indexedDB" in window) {
      const namesToDelete: string[] = [];
      if (typeof window.indexedDB.databases === "function") {
        try {
          const dbs = await window.indexedDB.databases();
          for (const db of dbs) {
            if (db.name === DATABASE_NAME) namesToDelete.push(db.name);
          }
        } catch (e) {
          logService.warn("DataService", `indexedDB.databases() failed: ${e}`);
          namesToDelete.push(DATABASE_NAME);
        }
      } else {
        namesToDelete.push(DATABASE_NAME);
      }

      await Promise.all(
        namesToDelete.map(
          (name) =>
            new Promise<void>((resolve) => {
              try {
                const req = window.indexedDB.deleteDatabase(name);
                req.onsuccess = () => resolve();
                req.onerror = () => resolve();
                req.onblocked = () => resolve();
              } catch (e) {
                logService.error(
                  "DataService",
                  `Failed to delete DB: ${name} - ${e}`,
                );
                resolve();
              }
            }),
        ),
      );
    }
  },
};

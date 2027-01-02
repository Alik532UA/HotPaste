/**
 * Advanced Log Service — Central log collection with levels and buffering.
 */

import { sessionStore } from "./sessionStore";

export type LogLevel = "debug" | "info" | "warn" | "error";

interface LogEntry {
  timestamp: Date;
  level: LogLevel;
  category: string;
  message: string;
  data?: unknown[];
}

const MAX_LOGS = 1000;
const SESSION_STORAGE_KEY = "logs";
let logs = $state<LogEntry[]>([]);
let errorCount = $state(0);

const EMAIL_REGEX = /[a-zA-Z0-9_.+-]+@[a-zA-Z0-9-]+\.[a-zA-Z0-9-.]+/g;
const SECRET_VALUE_REGEX =
  /\b(AIza[0-9A-Za-z_-]{20,}|AQ\.Ab[0-9A-Za-z_-]{20,}|sk-(?:ant-)?[0-9A-Za-z_-]{16,}|gsk_[0-9A-Za-z_-]{16,}|hf_[0-9A-Za-z_-]{16,}|gh[pousr]_[0-9A-Za-z_-]{20,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g;
const SENSITIVE_PARAM =
  /^(token|access_token|code|state|key|api_?key|password|secret|email)$/i;

export function maskText(str: string): string {
  return str
    .replace(EMAIL_REGEX, "***@***.***")
    .replace(SECRET_VALUE_REGEX, "[REDACTED]");
}

function scrubValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === "string") return maskText(value);
  if (!value || typeof value !== "object") return value;
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (value instanceof Error) {
    return {
      name: value.name,
      message: maskText(value.message),
      stack: value.stack ? maskText(value.stack) : undefined,
    };
  }
  if (Array.isArray(value)) return value.map((item) => scrubValue(item, seen));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = SENSITIVE_PARAM.test(k) ? "[REDACTED]" : scrubValue(v, seen);
  }
  return out;
}

export function scrubUrl(raw: string): string {
  try {
    const url = new URL(raw);
    for (const name of [...url.searchParams.keys()]) {
      if (SENSITIVE_PARAM.test(name)) url.searchParams.set(name, "REDACTED");
    }
    return url.toString();
  } catch {
    return maskText(raw);
  }
}

// Initialize from sessionStorage
if (typeof window !== "undefined") {
  try {
    const stored = sessionStore.get(SESSION_STORAGE_KEY);
    if (stored) {
      const parsed: unknown = JSON.parse(stored);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const record = parsed as { logs?: unknown; errorCount?: unknown };
        if (Array.isArray(record.logs)) {
          logs = record.logs
            .filter(
              (log): log is LogEntry =>
                !!log && typeof log === "object" && "message" in log,
            )
            .map((log) => ({
              ...log,
              timestamp: new Date(log.timestamp),
            }));
        }
        if (
          typeof record.errorCount === "number" &&
          Number.isFinite(record.errorCount) &&
          record.errorCount >= 0
        ) {
          errorCount = record.errorCount;
        }
      }
    }
  } catch (e) {
    console.error("Failed to parse logs from sessionStorage", e);
  }
}

/** Log visibility config */
export const logConfig: Record<string, boolean> = {
  app: true,
  appstate: true,
  filesystem: false,
  ui: true,
  hotkeys: false,
  fsstate: false,
  hotkeystate: false,
  startmenu: true,
  icons: false,
  dnd: false,
  header: false,
};

const levelStyles: Record<LogLevel, string> = {
  debug: "color: #888; font-weight: normal;",
  info: "color: #00d2ff; font-weight: bold;",
  warn: "color: #ffcc00; font-weight: bold;",
  error: "color: #ff4b4b; font-weight: bold;",
};

export const logService = {
  appVersion:
    typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "unknown",
  get entries() {
    return logs;
  },
  get errorCount() {
    return errorCount;
  },

  debug(category: string, message: string, ...data: unknown[]) {
    this.add("debug", category, message, data);
  },

  info(category: string, message: string, ...data: unknown[]) {
    this.add("info", category, message, data);
  },

  warn(category: string, message: string, ...data: unknown[]) {
    this.add("warn", category, message, data);
  },

  error(category: string, message: string, ...data: unknown[]) {
    this.add("error", category, message, data);
  },

  /** Generic log method for backward compatibility or custom levels */
  log(levelOrCategory: string, message: string, ...data: unknown[]) {
    const level: LogLevel = ["debug", "info", "warn", "error"].includes(
      levelOrCategory,
    )
      ? (levelOrCategory as LogLevel)
      : "info";

    const category = level === levelOrCategory ? "APP" : levelOrCategory;
    this.add(level, category, message, data);
  },

  add(level: LogLevel, category: string, message: string, data: unknown[]) {
    const cat = category.toLowerCase();
    if (cat in logConfig && !logConfig[cat] && level !== "error") return;

    const scrubbedData =
      data.length > 0 ? data.map((item) => scrubValue(item)) : undefined;

    const entry: LogEntry = {
      timestamp: new Date(),
      level,
      category: category.toUpperCase(),
      message: maskText(message),
      data: scrubbedData,
    };

    // Add to reactive buffer
    logs.push(entry);
    if (logs.length > MAX_LOGS) logs.shift();

    if (level === "error") {
      errorCount++;
    }

    // Save to sessionStorage
    if (typeof window !== "undefined") {
      try {
        sessionStore.set(
          SESSION_STORAGE_KEY,
          JSON.stringify({ logs, errorCount }),
        );
      } catch (e) {
        // Ignore storage quota errors
      }
    }

    // Console output (use masked entry.message and scrubbed data)
    const timeStr = entry.timestamp.toLocaleTimeString("uk-UA");
    if (import.meta.env.DEV || level === "error") {
      console.log(
        `%c[${timeStr}] [${entry.level.toUpperCase()}] [${entry.category}] %c${entry.message}`,
        levelStyles[level],
        "color: inherit; font-weight: normal;",
        ...(scrubbedData ?? []),
      );
    }

    // Expose to window for manual export
    if (typeof window !== "undefined") {
      window.__logs = logs;
    }
  },

  getRecentLogsText(): string {
    return logs
      .map((e) => {
        let dataStr = "";
        if (e.data) {
          const seen = new WeakSet<object>();
          try {
            dataStr = JSON.stringify(
              e.data,
              (_, v) => {
                if (v && typeof v === "object") {
                  if (seen.has(v as object)) return "[Circular]";
                  seen.add(v as object);
                }
                if (v instanceof Error) {
                  const errObj: Record<string, unknown> = {
                    message: v.message,
                    stack: v.stack,
                    name: v.name,
                  };
                  // Safely copy other properties
                  for (const key in v) {
                    if (
                      key !== "message" &&
                      key !== "stack" &&
                      key !== "name"
                    ) {
                      errObj[key] = v[key as keyof Error];
                    }
                  }
                  return errObj;
                }
                return v;
              },
              2,
            );
          } catch {
            dataStr = "[Unserializable]";
          }
        }
        return `[${e.timestamp.toISOString()}] [${e.level.toUpperCase()}] [${e.category}] ${e.message} ${dataStr}`;
      })
      .join("\n");
  },

  getReport(): string {
    const inBrowser = typeof window !== "undefined";
    const header = [
      "--- LOG REPORT ---",
      `DATE: ${new Date().toISOString()}`,
      `VERSION: ${this.appVersion}`,
      `URL: ${inBrowser ? scrubUrl(window.location.href) : "SSR"}`,
      `DEVICE: ${inBrowser ? navigator.userAgent : "SSR"}`,
      `ONLINE: ${inBrowser ? navigator.onLine : "n/a"}`,
      `ERRORS: ${errorCount}`,
      "---",
    ].join("\n");
    return `${header}\n${this.getRecentLogsText()}`;
  },

  clear() {
    logs = [];
    errorCount = 0;
    if (typeof window !== "undefined") {
      sessionStore.remove(SESSION_STORAGE_KEY);
    }
  },
};

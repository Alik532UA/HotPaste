// src/secrets-in-git.test.ts — GATE-SECRETS-IN-GIT (SECURITY-v11 § 4.4)
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  googleKeysIn,
  secretFormsIn,
} from "../scripts/check-build/secret-forms.mjs";

/** Де ключ `AIza…` законний: публічний конфіг у джерелі (§ 4.2.1, § 4.2.2). */
const PUBLIC_KEY_FILES: readonly string[] = [];

const tracked = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
  .split("\0")
  .filter(Boolean);

/** Текст відстежуваного файлу; двійковий (NUL у перших 8000 байтах) пропускається. */
function textOf(path: string): string | null {
  if (!existsSync(path)) return null;
  const bytes = readFileSync(path);
  return bytes.subarray(0, 8000).includes(0) ? null : bytes.toString("utf8");
}

describe("секрети не потрапляють у git (§ 4.4)", () => {
  it("перевірка жива: git ls-files віддав файли", () => {
    expect(tracked.length).toBeGreaterThan(0);
  });

  it(".gitignore ховає .env*, .dev.vars* і .private/, але не .env.example", () => {
    const probes = [
      ".env",
      ".env.local",
      ".env.production",
      ".envrc",
      ".dev.vars",
      ".dev.vars.production",
      ".private/notes.md",
    ];
    const out = spawnSync(
      "git",
      ["check-ignore", "--no-index", ...probes, ".env.example"],
      {
        encoding: "utf8",
      },
    ).stdout;
    const ignored = new Set(out.split(/\r?\n/).filter(Boolean));
    expect(
      probes.filter((p) => !ignored.has(p)),
      "не ігноруються",
    ).toEqual([]);
    expect(ignored.has(".env.example"), ".env.example мусить комітитися").toBe(
      false,
    );
  });

  it(".env* (крім .env.example), .dev.vars* і .private/ не відстежуються", () => {
    const leaked = tracked.filter(
      (p) =>
        /(^|\/)\.private\//.test(p) ||
        /(^|\/)\.dev\.vars(\.[^/]*)?$/.test(p) ||
        (/(^|\/)\.env[^/]*(\/|$)/.test(p) && !/(^|\/)\.env\.example$/.test(p)),
    );
    expect(
      leaked,
      "у git те, що мусить лишитися локальним: ротація значень, потім git rm --cached",
    ).toEqual([]);
  });

  it("жоден відстежуваний файл не містить значення у формі секрету", () => {
    const found: string[] = [];
    for (const path of tracked) {
      const text = textOf(path);
      if (text === null) continue;
      for (const what of secretFormsIn(text)) found.push(`${path}: ${what}`);
      if (!PUBLIC_KEY_FILES.includes(path))
        for (const key of googleKeysIn(text))
          found.push(
            `${path}: ключ Google ${key.slice(0, 8)}… поза PUBLIC_KEY_FILES`,
          );
    }
    expect(found, found.join("\n")).toEqual([]);
  });

  it("кожен файл із PUBLIC_KEY_FILES відстежується — інакше виняток не діє ні на що", () => {
    expect(PUBLIC_KEY_FILES.filter((p) => !tracked.includes(p))).toEqual([]);
  });
});

// @vitest-environment node
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * SECURITY-v11 § 16 — інваріанти безпеки по джерелах для HotPaste.
 */

const ROOT = process.cwd();

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full.replace(/\\/g, "/"));
  }
  return out;
}

const sources = walk(join(ROOT, "src"))
  .filter((f) => /\.(ts|svelte|html|css)$/.test(f))
  .filter((f) => !/\.(test|spec)\.ts$/.test(f))
  .map((f) => f.slice(ROOT.replace(/\\/g, "/").length + 1));

const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

const withoutComments = (source: string) =>
  source
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");

describe("безпека — джерела", () => {
  it("перевірка жива: джерела знайдено", () => {
    expect(sources.length, "сканер шукає не там").toBeGreaterThan(20);
  });

  it("немає eval, Function, document.write і рядкових таймерів (SECURITY-v11 § 13)", () => {
    const bad = sources.filter((f) =>
      /\beval\s*\(|(?:new\s+)?\bFunction\s*\(|document\.write\s*\(|set(?:Timeout|Interval)\s*\(\s*['"`]/.test(
        withoutComments(read(f)),
      ),
    );
    expect(bad, `заборонені конструкції:\n${bad.join("\n")}`).toEqual([]);
  });

  it("санітизатор не підмінений регулярками — використовується DOMPurify (SEC-HTML-SANITIZE)", () => {
    const sanitizer = read("src/lib/security/sanitize.ts");
    expect(sanitizer).toContain("DOMPurify");
    expect(sanitizer).toContain("DOMPurify.sanitize");
    expect(sanitizer).not.toMatch(/\.replace\s*\(\s*\/<script/);
  });

  it("кожен {@html} санітизований або дозволений (SECURITY-v11 § 5.2)", () => {
    const bad: string[] = [];
    for (const file of sources.filter((f) => f.endsWith(".svelte"))) {
      for (const match of withoutComments(read(file)).matchAll(
        /\{@html\s+([^}]+)\}/g,
      )) {
        const expression = match[1];
        const allowed = /\bsanitize(?:Html|Svg)?\s*\(|\bjsonLdScript\s*\(/.test(
          expression,
        );
        if (!allowed)
          bad.push(`${file}: {@html ${expression.trim().slice(0, 48)}}`);
      }
    }
    expect(bad, `неперевірений {@html}:\n${bad.join("\n")}`).toEqual([]);
  });
});

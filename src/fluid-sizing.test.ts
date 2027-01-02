import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const SRC = join(process.cwd(), "src");

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(svelte|css)$/.test(entry)) out.push(full.replace(/\\/g, "/"));
  }
  return out;
}

const files = walk(SRC);

describe("FLUID-SIZING-v10 canon in HotPaste", () => {
  it("scans style files", () => {
    expect(files.length).toBeGreaterThan(5);
  });

  it("no repeat() uses bare 1fr (FLUID-SIZING-v10 § 1)", () => {
    const offenders: string[] = [];
    const BARE_1FR = /repeat\(\s*\d+\s*,\s*1fr\s*\)/g;
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(BARE_1FR)) {
        offenders.push(`${file}: ${m[0]}`);
      }
    }
    expect(
      offenders,
      "Use repeat(N, minmax(0, 1fr)) instead of bare 1fr",
    ).toEqual([]);
  });

  it("no minmax() has an unwrapped pixel floor (FLUID-SIZING-v10 § 1)", () => {
    const offenders: string[] = [];
    const HARD_FLOOR = /minmax\(\s*(?!min\()[\d.]+(?:px|rem|em|ch)\s*,/g;
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(HARD_FLOOR)) {
        offenders.push(`${file}: ${m[0]}`);
      }
    }
    expect(offenders, "Wrap rigid floors in min(Npx, 100%)").toEqual([]);
  });

  it("prefers dvh over bare vh in CSS (FLUID-SIZING-v11 § 3)", () => {
    const offenders: string[] = [];
    // Попередня регулярка `(?<![a-zA-Z0-9_-])(?<![dls])vh\b` мовчки пропускала
    // `100vh` і `75vh`, бо цифра перед `vh` підпадала під `[a-zA-Z0-9_-]`.
    const BARE_VH = /\d+(?:\.\d+)?vh\b/;
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      text.split("\n").forEach((line, idx) => {
        if (
          BARE_VH.test(line) &&
          (line.includes(":") || line.includes("calc("))
        ) {
          offenders.push(`${file}:${idx + 1} ${line.trim()}`);
        }
      });
    }
    expect(offenders, "Use dvh instead of bare vh").toEqual([]);
  });
});

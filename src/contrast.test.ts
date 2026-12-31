// @vitest-environment node
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  AA_LARGE,
  AA_NORMAL,
  contrast,
  parseColor,
  type Rgb,
} from "./lib/utils/contrast";

/**
 * Автотест контрасту тексту й тла в кожній темі HotPaste — у спокої, наведенні й фокусі.
 *
 * Побудовано за зразком `teatralo4ka.odesa.ua/src/contrast.test.ts`:
 * розв'язує граф `var(--token)` у кожній темі (`dark-gray`, `light-gray`, `orange`, `green`)
 * і перевіряє кожну пару `color` + `background`/`background-color` за WCAG 2.x AA.
 *
 * Напівпрозорі тла, `color-mix()` і градієнти не розв'язуються статично — їх кількість
 * чесно виводиться у звіті як `Непокрито`, а рантайм-замір живе в Playwright (`tests/e2e/contrast.spec.ts`).
 */

const THEMES = ["dark-gray", "light-gray", "orange", "green"] as const;
type Theme = (typeof THEMES)[number];

const THEME_SELECTORS: Record<Theme, RegExp> = {
  "dark-gray": /:root,\s*\[data-theme="dark-gray"\]\s*\{/,
  "light-gray": /\[data-theme="light-gray"\]\s*\{/,
  orange: /\[data-theme="orange"\]\s*\{/,
  green: /\[data-theme="green"\]\s*\{/,
};

const EXCEPTIONS: {
  selector: string;
  theme: Theme | "*";
  ratio: number;
  why: string;
}[] = [];

type Decl = {
  color?: string;
  background?: string;
  fontSize?: string;
  fontWeight?: string;
};

const IS_STATE = /:hover|:focus-visible|:focus|:active/;
const STRIP_STATE = /:hover|:focus-visible|:focus|:active/g;

function readThemeTokens(): Map<Theme, Map<string, string>> {
  const css = readFileSync("src/styles/themes.css", "utf8").replace(
    /\/\*[\s\S]*?\*\//g,
    "",
  );
  const perTheme = new Map<Theme, Map<string, string>>();
  for (const theme of THEMES) {
    const map = new Map<string, string>();
    const m = THEME_SELECTORS[theme].exec(css);
    if (m) {
      const body = css.slice(m.index + m[0].length).split(/^\}/m)[0];
      for (const d of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
        map.set(d[1], d[2].trim());
      }
    }
    perTheme.set(theme, map);
  }
  return perTheme;
}

class TokenResolver {
  private readonly perTheme = readThemeTokens();

  resolve(name: string, theme: Theme, depth = 0): Rgb | null {
    if (depth > 10) return null;
    const raw = this.perTheme.get(theme)?.get(name);
    if (raw === undefined) return null;
    return this.resolveValue(raw, theme, depth + 1);
  }

  resolveValue(value: string, theme: Theme, depth = 0): Rgb | null {
    if (depth > 10) return null;
    const v = value.replace(/!important/g, "").trim();
    const direct = parseColor(v);
    if (direct) return direct;
    const m = /^var\(\s*(--[\w-]+)\s*(?:,\s*([\s\S]+))?\)$/.exec(v);
    if (!m) return null;
    const resolved = this.resolve(m[1], theme, depth + 1);
    if (resolved) return resolved;
    return m[2] ? this.resolveValue(m[2], theme, depth + 1) : null;
  }
}

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith(".svelte")) out.push(p);
  }
  return out;
}

function styleBlock(source: string): string {
  return source.match(/<style[^>]*>([\s\S]*)<\/style>/)?.[1] ?? "";
}

const cleanVal = (raw: string) => raw.replace(/!important/g, "").trim();

function parseRules(css: string): { selector: string; decl: Decl }[] {
  const out: { selector: string; decl: Decl }[] = [];
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = m[1].trim().replace(/\s+/g, " ");
    if (!selector || selector.startsWith("@") || selector.startsWith("%")) {
      continue;
    }
    const body = m[2];
    const decl: Decl = {};
    for (const d of body.matchAll(/([a-z-]+)\s*:\s*([^;]+);?/g)) {
      const prop = d[1];
      if (prop === "color") decl.color = cleanVal(d[2]);
      else if (prop === "background" || prop === "background-color") {
        decl.background = cleanVal(d[2]);
      } else if (prop === "font-size") decl.fontSize = cleanVal(d[2]);
      else if (prop === "font-weight") decl.fontWeight = cleanVal(d[2]);
    }
    if (decl.color || decl.background) out.push({ selector, decl });
  }
  return out;
}

function isLarge(decl: Decl): boolean {
  const size = decl.fontSize;
  if (!size) return false;
  const rem = /^([\d.]+)rem$/.exec(size);
  const px = /^([\d.]+)px$/.exec(size);
  const pxVal = rem ? parseFloat(rem[1]) * 16 : px ? parseFloat(px[1]) : NaN;
  if (Number.isNaN(pxVal)) return false;
  const bold = (parseInt(decl.fontWeight ?? "400", 10) || 400) >= 700;
  return pxVal >= 24 || (pxVal >= 18.66 && bold);
}

type Finding = {
  file: string;
  selector: string;
  state: string;
  theme: Theme;
  ratio: number;
  need: number;
  fg: Rgb;
  bg: Rgb;
};

describe("контраст тексту й тла в HotPaste", () => {
  const resolver = new TokenResolver();
  const files = [...walk("src"), "src/app.css"];

  let pairsChecked = 0;
  let uncovered = 0;
  const findings: Finding[] = [];

  for (const file of files) {
    const source = readFileSync(file, "utf8");
    const css = file.endsWith(".css") ? source : styleBlock(source);
    if (!css) continue;

    const parsed = parseRules(css);
    const base = new Map<string, Decl>();
    for (const { selector, decl } of parsed) {
      if (IS_STATE.test(selector)) continue;
      for (const part of selector.split(",").map((s) => s.trim())) {
        const prev = base.get(part) ?? {};
        base.set(part, { ...prev, ...decl });
      }
    }

    for (const { selector, decl } of parsed) {
      const isState = IS_STATE.test(selector);
      const parts = selector.split(",").map((s) => s.trim());
      for (const part of parts) {
        const root = part.replace(STRIP_STATE, "").trim();
        const inherited = base.get(root) ?? {};
        const effective: Decl = { ...inherited, ...decl };
        if (!effective.color || !effective.background) {
          uncovered++;
          continue;
        }
        const need = isLarge(effective) ? AA_LARGE : AA_NORMAL;
        for (const theme of THEMES) {
          const fg = resolver.resolveValue(effective.color, theme);
          const bg = resolver.resolveValue(effective.background, theme);
          if (!fg || !bg) {
            uncovered++;
            continue;
          }
          pairsChecked++;
          const ratio = contrast(fg, bg);
          if (ratio >= need) continue;
          const allowed = EXCEPTIONS.some(
            (e) =>
              part.includes(e.selector) &&
              (e.theme === "*" || e.theme === theme),
          );
          if (allowed) continue;
          findings.push({
            file,
            selector: part,
            state: isState ? "наведення/фокус" : "спокій",
            theme,
            ratio,
            need,
            fg,
            bg,
          });
        }
      }
    }
  }

  it("граф токенів розв'язується в усіх 4 темах", () => {
    for (const theme of THEMES) {
      expect(
        resolver.resolve("--color-text-primary", theme),
        theme,
      ).not.toBeNull();
      expect(resolver.resolve("--color-accent", theme), theme).not.toBeNull();
      expect(
        resolver.resolve("--color-accent-violet", theme),
        theme,
      ).not.toBeNull();
      expect(
        resolver.resolve("--color-on-accent", theme),
        theme,
      ).not.toBeNull();
      expect(
        resolver.resolve("--color-on-violet", theme),
        theme,
      ).not.toBeNull();
    }
  });

  it("знаходить пари «тло+текст» для перевірки", () => {
    expect(pairsChecked).toBeGreaterThan(20);
  });

  it("кожна статично розв'язана пара «тло+текст» проходить WCAG AA", () => {
    const hex = (c: Rgb) =>
      "#" + c.map((v) => v.toString(16).padStart(2, "0")).join("");
    const report = findings
      .sort((a, b) => a.ratio - b.ratio)
      .map(
        (f) =>
          `${f.ratio.toFixed(2)}:1 (треба ${f.need})  ${f.theme}/${f.state}  ${f.file}\n      ${f.selector}  текст ${hex(f.fg)} на ${hex(f.bg)}`,
      )
      .join("\n");

    expect(
      findings.map((f) => `${f.theme} ${f.file} ${f.selector}`),
      `\nПар перевірено: ${pairsChecked}. Непокрито (прозоре, color-mix, градієнти, успадкування): ${uncovered}.\n\n${report}\n`,
    ).toEqual([]);
  });

  it("базовий текст і приглушений текст читабельні на --color-bg-secondary у кожній темі", () => {
    const bad: string[] = [];
    for (const theme of THEMES) {
      const bg = resolver.resolve("--color-bg-secondary", theme);
      if (!bg) continue;
      for (const token of [
        "--color-text-primary",
        "--color-text-secondary",
        "--color-text-muted",
      ]) {
        const fg = resolver.resolve(token, theme);
        if (!fg) continue;
        const r = contrast(fg, bg);
        if (r < AA_NORMAL) {
          bad.push(
            `${theme}: ${token} on --color-bg-secondary = ${r.toFixed(2)}:1 (< ${AA_NORMAL})`,
          );
        }
      }
    }
    expect(bad, bad.join("\n")).toEqual([]);
  });

  it("контраст тексту на кнопках --color-accent / --color-accent-violet проходить WCAG AA", () => {
    const bad: string[] = [];
    for (const theme of THEMES) {
      for (const [bgTok, fgTok] of [
        ["--color-accent", "--color-on-accent"],
        ["--color-accent-violet", "--color-on-violet"],
        ["--color-accent-cyan", "--color-on-cyan"],
      ] as const) {
        const bg = resolver.resolve(bgTok, theme);
        const fg = resolver.resolve(fgTok, theme);
        if (!bg || !fg) continue;
        const r = contrast(fg, bg);
        if (r < AA_NORMAL) {
          bad.push(
            `${theme}: ${fgTok} on ${bgTok} = ${r.toFixed(2)}:1 (< ${AA_NORMAL})`,
          );
        }
      }
    }
    expect(bad, bad.join("\n")).toEqual([]);
  });
});

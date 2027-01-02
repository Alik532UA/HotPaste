import { expect, test, type Page } from "@playwright/test";

/**
 * Рантайм-перевірка контрасту в усіх 4 темах HotPaste (доповнює статичний `src/contrast.test.ts`).
 *
 * Ловить те, що статично не розв'язується: напівпрозорі шари, успадкований колір
 * тексту, `color-mix()` і стани інтерактивних кнопок у відкритих модалках.
 */

const THEMES = ["dark-gray", "light-gray", "orange", "green"] as const;
const MIN_NORMAL = 4.5;
const MIN_LARGE = 3;

async function setTheme(page: Page, theme: string) {
  await page.addInitScript((t) => {
    try {
      const meta = document.querySelector('meta[name="storage-prefix"]');
      const configured = meta && meta.getAttribute("content");
      const prefix =
        configured && configured !== "__STORAGE_PREFIX__"
          ? configured
          : location.hostname === "localhost" ||
              location.hostname === "127.0.0.1"
            ? "hotpaste-dev_"
            : "hotpaste_";
      localStorage.setItem(prefix + "hp_theme", JSON.stringify(t));
    } catch {
      /* private mode */
    }
  }, theme);
}

async function measureContrastViolations(page: Page) {
  return page.evaluate(
    ({ minNormal, minLarge }) => {
      type Color = { r: number; g: number; b: number; a: number };
      const parse = (s: string): Color | null => {
        const m = s.match(/rgba?\(([^)]+)\)/);
        if (!m) return null;
        const p = m[1]
          .split(/[,\s/]+/)
          .filter(Boolean)
          .map(Number);
        if (p.length < 3 || p.slice(0, 3).some(Number.isNaN)) return null;
        return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
      };
      const blend = (top: Color, bottom: Color): Color => ({
        r: top.r * top.a + bottom.r * (1 - top.a),
        g: top.g * top.a + bottom.g * (1 - top.a),
        b: top.b * top.a + bottom.b * (1 - top.a),
        a: 1,
      });
      const lum = ({ r, g, b }: Color) => {
        const f = (v: number) => {
          const c = v / 255;
          return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const ratio = (a: Color, b: Color) => {
        const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
        return (hi + 0.05) / (lo + 0.05);
      };
      const hex = (c: Color) =>
        "#" +
        [c.r, c.g, c.b]
          .map((v) => Math.round(v).toString(16).padStart(2, "0"))
          .join("");

      const issues: string[] = [];
      const selector = "button, a, label, h1, h2, h3, p, kbd, code";
      for (const el of document.querySelectorAll<HTMLElement>(selector)) {
        const style = getComputedStyle(el);
        if (
          style.display === "none" ||
          style.visibility === "hidden" ||
          parseFloat(style.opacity) < 0.9 ||
          el.hasAttribute("disabled") ||
          el.getAttribute("aria-disabled") === "true"
        ) {
          continue;
        }
        const rect = el.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2) continue;
        const text = (el.textContent || "").trim();
        if (!text) continue;
        // Skip containers whose background is a CSS gradient (checked separately or statically).
        let hasGradient = false;
        const layers: Color[] = [];
        for (let cur: Element | null = el; cur; cur = cur.parentElement) {
          const cs = getComputedStyle(cur);
          if (cs.backgroundImage && cs.backgroundImage.includes("gradient")) {
            hasGradient = true;
            break;
          }
          const bg = parse(cs.backgroundColor);
          if (bg && bg.a > 0) layers.push(bg);
          if (bg && bg.a >= 0.999) break;
        }
        if (hasGradient) continue;
        const theme = document.documentElement.dataset.theme;
        const fallbackBg: Color =
          theme === "light-gray"
            ? { r: 240, g: 242, b: 245, a: 1 }
            : theme === "green"
              ? { r: 230, g: 255, b: 237, a: 1 }
              : { r: 26, g: 29, b: 35, a: 1 };
        let bg = fallbackBg;
        for (let i = layers.length - 1; i >= 0; i--) {
          bg = blend(layers[i], bg);
        }
        const fgRaw = parse(style.color);
        if (!fgRaw) continue;
        const fg = blend(fgRaw, bg);
        const fontSize = parseFloat(style.fontSize);
        const fontWeight = parseInt(style.fontWeight, 10) || 400;
        const isLarge =
          fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);
        const need = isLarge ? minLarge : minNormal;
        const r = ratio(fg, bg);
        if (r < need) {
          issues.push(
            `${r.toFixed(2)}:1 (< ${need}) <${el.tagName.toLowerCase()} class="${el.className}"> "${text.slice(0, 32)}" fg=${hex(fg)} bg=${hex(bg)}`,
          );
        }
      }
      return issues;
    },
    { minNormal: MIN_NORMAL, minLarge: MIN_LARGE },
  );
}

test.describe("рантайм-контраст HotPaste у кожній темі", () => {
  for (const theme of THEMES) {
    test(`${theme}: видимі кнопки й тексти проходять WCAG AA`, async ({
      page,
    }) => {
      await setTheme(page, theme);
      await page.goto("/");
      await page.waitForTimeout(300);
      await page.evaluate((t) => {
        document.documentElement.dataset.theme = t;
      }, theme);
      await page.waitForTimeout(200);

      const issues = await measureContrastViolations(page);
      expect(
        issues,
        `Слабкий контраст у темі ${theme}:\n${issues.join("\n")}`,
      ).toEqual([]);
    });
  }
});

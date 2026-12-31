export type Rgb = [number, number, number];

export const AA_NORMAL = 4.5;
export const AA_LARGE = 3;

const NAMED: Record<string, Rgb> = {
  white: [255, 255, 255],
  black: [0, 0, 0],
};

/** Parses `#abc`, `#aabbcc`, `rgb(...)`, `rgba(...)` (opaque only), `white`, `black`. */
export function parseColor(value: string): Rgb | null {
  const v = value.trim().toLowerCase();
  if (v in NAMED) return NAMED[v];
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(v);
  if (hex) {
    const h = hex[1];
    const full =
      h.length === 3
        ? h
            .split("")
            .map((c) => c + c)
            .join("")
        : h;
    return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as Rgb;
  }
  const rgb = /^rgba?\(([^)]+)\)$/.exec(v);
  if (rgb) {
    const parts = rgb[1]
      .split(/[\s,/]+/)
      .filter(Boolean)
      .map(Number);
    if (parts.length >= 4 && parts[3] < 0.999) return null;
    if (parts.slice(0, 3).some(Number.isNaN)) return null;
    return parts.slice(0, 3) as Rgb;
  }
  return null;
}

/** Relative luminance according to WCAG 2.x, from 0 (black) to 1 (white). */
export function luminance([r, g, b]: Rgb): number {
  const f = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

/** WCAG 2.x contrast ratio between two opaque RGB colors, from 1 to 21. */
export function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

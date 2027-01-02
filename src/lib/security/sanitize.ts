import DOMPurify from "dompurify";

/**
 * Санітизація HTML та SVG через DOMPurify (SECURITY-v11 § 5.2, SEC-HTML-SANITIZE).
 *
 * Замінює старий regex-фільтр, який не перекривав `javascript:`-посилання,
 * вкладені теги, `<iframe srcdoc>` та `<svg><set/animate ...>`.
 */
export function sanitizeHtml(dirty: string): string {
  if (!dirty) return "";
  return DOMPurify.sanitize(dirty, {
    USE_PROFILES: { html: true },
  });
}

export function sanitizeSvg(svg: string): string {
  if (!svg) return "";
  return DOMPurify.sanitize(svg, {
    USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_TAGS: ["script", "foreignObject", "a", "animate", "set"],
    FORBID_ATTR: ["href", "xlink:href"],
  });
}

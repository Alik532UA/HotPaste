import { describe, expect, it } from "vitest";
import { uk } from "./lib/i18n/locales/uk";
import { en } from "./lib/i18n/locales/en";

/**
 * Паритет локалей `uk` і `en` (I18N-v11 § 7, `GATE-I18N-PARITY`).
 *
 * Забутий ключ, порожній рядок або кирилиця в англійському словнику
 * непомітні на збірці, а вилазять уже в інтерфейсі іншої мови.
 */
function flatten(
  obj: Record<string, unknown>,
  prefix = "",
  out = new Map<string, string>(),
): Map<string, string> {
  for (const [key, value] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") {
      out.set(path, value);
    } else if (value && typeof value === "object" && !Array.isArray(value)) {
      flatten(value as Record<string, unknown>, path, out);
    } else {
      throw new Error(`Непідтримуване значення словника за ключем ${path}`);
    }
  }
  return out;
}

const placeholders = (text: string): string[] =>
  [...text.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]).sort();

describe("паритет словників i18n (uk ↔ en)", () => {
  const ukMap = flatten(uk as unknown as Record<string, unknown>);
  const enMap = flatten(en as unknown as Record<string, unknown>);

  it("словники не порожні", () => {
    expect(ukMap.size).toBeGreaterThan(50);
    expect(enMap.size).toBeGreaterThan(50);
  });

  it("набори ключів збігаються в обидва боки", () => {
    const missingInEn = [...ukMap.keys()].filter((k) => !enMap.has(k));
    const missingInUk = [...enMap.keys()].filter((k) => !ukMap.has(k));
    expect(missingInEn, `немає в en.ts: ${missingInEn.join(", ")}`).toEqual([]);
    expect(missingInUk, `немає в uk.ts: ${missingInUk.join(", ")}`).toEqual([]);
  });

  it("немає порожніх перекладів, забутої кирилиці в en та розходження плейсхолдерів", () => {
    const issues: string[] = [];
    for (const [key, ukVal] of ukMap) {
      const enVal = enMap.get(key);
      if (!ukVal.trim()) issues.push(`${key}: порожнє uk`);
      if (enVal !== undefined) {
        if (!enVal.trim()) issues.push(`${key}: порожнє en`);
        if (/[а-яїєґі]/i.test(enVal)) issues.push(`${key}: кирилиця в en`);
        const ukPh = placeholders(ukVal).join(",");
        const enPh = placeholders(enVal).join(",");
        if (ukPh !== enPh) {
          issues.push(`${key}: різні плейсхолдери (uk=${ukPh}, en=${enPh})`);
        }
      }
    }
    expect(issues, issues.join("\n")).toEqual([]);
  });
});

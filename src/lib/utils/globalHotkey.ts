/**
 * Клавіша, яка викликає застосунок з будь-якого місця, — що саме можна нею
 * зробити.
 *
 * Гак клавіатури ЗАБИРАЄ цю клавішу в усіх програм. Сама літера як клавіша
 * виклику означала б, що людина більше не може її надрукувати ніде, тому тут
 * сувороше, ніж із клавішами карток.
 */
import { getHotkeyLabel, getWinVK } from "./keyboardLayout";

export type HotkeyProblem =
  "needsModifier" | "winKey" | "reserved" | "unsupported";

export type HotkeyPress =
  | { kind: "cancel" }
  /** Затиснуто лише модифікатори: показуємо й чекаємо далі. */
  | { kind: "held"; label: string }
  | { kind: "refused"; label: string; problem: HotkeyProblem }
  | { kind: "combo"; label: string; combo: string };

type KeyPress = Pick<
  KeyboardEvent,
  "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey"
>;

/** Нічого не друкують, тож годяться й без модифікатора. */
const WORKS_ALONE = /^(F([1-9]|1[0-2])|Insert|CapsLock)$/;

const MODIFIER_CODE = /^(Control|Alt|Shift|Meta|OS)(Left|Right)?$/;

/** Без цих комбінацій інші програми стають непридатними. */
const RESERVED = new Set([
  "Alt+F4",
  "Alt+Tab",
  "Ctrl+KeyA",
  "Ctrl+KeyC",
  "Ctrl+KeyS",
  "Ctrl+KeyV",
  "Ctrl+KeyX",
  "Ctrl+KeyY",
  "Ctrl+KeyZ",
]);

/** Чому цю клавішу не можна зробити глобальною; `null` — можна. */
export function hotkeyProblem(combo: string): HotkeyProblem | null {
  if (combo === "Win") return null;
  const parts = combo.split("+");
  const code = parts.pop() ?? "";
  if (parts.includes("Win")) return "winKey";
  if (!getWinVK(combo).vk) return "unsupported";
  if (RESERVED.has(combo)) return "reserved";
  // Shift сам не рятує: Shift+A — це звичайна велика літера.
  if (
    !parts.includes("Ctrl") &&
    !parts.includes("Alt") &&
    !WORKS_ALONE.test(code)
  )
    return "needsModifier";
  return null;
}

/** Підпис для людини: `Ctrl+Alt+KeyQ` → `Ctrl + Alt + Q`. */
export function hotkeyLabel(combo: string): string {
  return combo
    .split("+")
    .map((part) => (part === "Space" ? part : getHotkeyLabel(part)))
    .join(" + ");
}

export function readHotkey(event: KeyPress): HotkeyPress {
  if (event.code === "Escape") return { kind: "cancel" };

  const parts: string[] = [];
  if (event.metaKey) parts.push("Win");
  if (event.ctrlKey) parts.push("Ctrl");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  if (MODIFIER_CODE.test(event.code))
    return { kind: "held", label: parts.join(" + ") };

  const combo = [...parts, event.code].join("+");
  const label = hotkeyLabel(combo);
  const problem = hotkeyProblem(combo);
  return problem
    ? { kind: "refused", label, problem }
    : { kind: "combo", label, combo };
}

import { describe, expect, it } from "vitest";
import { hotkeyLabel, hotkeyProblem, readHotkey } from "./globalHotkey";
import { getWinVK } from "./keyboardLayout";

const press = (code: string, held = "") =>
  readHotkey({
    code,
    ctrlKey: held.includes("ctrl"),
    altKey: held.includes("alt"),
    shiftKey: held.includes("shift"),
    metaKey: held.includes("win"),
  });

describe("запис глобальної клавіші", () => {
  it("Escape скасовує, хоч би що було затиснуто", () => {
    expect(press("Escape")).toEqual({ kind: "cancel" });
    expect(press("Escape", "ctrl shift")).toEqual({ kind: "cancel" });
  });

  it("показує затиснуті модифікатори, але ще нічого не обирає", () => {
    expect(press("ControlLeft", "ctrl")).toEqual({
      kind: "held",
      label: "Ctrl",
    });
    expect(press("ShiftRight", "ctrl alt shift")).toEqual({
      kind: "held",
      label: "Ctrl + Alt + Shift",
    });
    expect(press("AltLeft")).toEqual({ kind: "held", label: "" });
  });

  it("комбінація готова до запису", () => {
    expect(press("KeyQ", "ctrl alt")).toEqual({
      kind: "combo",
      combo: "Ctrl+Alt+KeyQ",
      label: "Ctrl + Alt + Q",
    });
  });

  it.each(["KeyQ", "Digit1", "Space", "Enter", "Comma"])(
    "%s без Ctrl чи Alt не приймається, навіть із Shift",
    (code) => {
      expect(press(code)).toMatchObject({ problem: "needsModifier" });
      expect(press(code, "shift")).toMatchObject({ problem: "needsModifier" });
      expect(press(code, "alt")).toMatchObject({ kind: "combo" });
    },
  );

  it("клавіші, що нічого не друкують, годяться самі", () => {
    expect(press("F9")).toMatchObject({ kind: "combo", combo: "F9" });
    expect(press("Insert")).toMatchObject({ kind: "combo" });
  });

  it("чужі й невідомі комбінації відхиляє з причиною", () => {
    expect(press("KeyD", "win")).toMatchObject({ problem: "winKey" });
    expect(press("KeyC", "ctrl")).toMatchObject({ problem: "reserved" });
    expect(press("F4", "alt")).toMatchObject({ problem: "reserved" });
    expect(press("MediaPlayPause", "ctrl")).toMatchObject({
      problem: "unsupported",
    });
  });
});

describe("збережена глобальна клавіша", () => {
  it("готові варіанти годяться, сама літера — ні", () => {
    expect(hotkeyProblem("Win")).toBeNull();
    expect(hotkeyProblem("Alt+Space")).toBeNull();
    expect(hotkeyProblem("KeyQ")).toBe("needsModifier");
    expect(hotkeyProblem("")).toBe("unsupported");
  });

  it("підпис читається людиною", () => {
    expect(hotkeyLabel("Win")).toBe("Win");
    expect(hotkeyLabel("Alt+Space")).toBe("Alt + Space");
    expect(hotkeyLabel("Ctrl+Shift+Semicolon")).toBe("Ctrl + Shift + ;");
  });

  it("жоден модифікатор не губиться дорогою до Windows", () => {
    expect(getWinVK("Win")).toEqual({
      vk: 0x5b,
      ctrl: false,
      alt: false,
      shift: false,
    });
    expect(getWinVK("Ctrl+Alt+Shift+KeyQ")).toEqual({
      vk: 0x51,
      ctrl: true,
      alt: true,
      shift: true,
    });
    expect(getWinVK("Alt+Space")).toMatchObject({ vk: 0x20, alt: true });
  });
});

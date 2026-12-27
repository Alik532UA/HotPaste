import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
  isTauri: true,
  invoke: vi.fn(),
  hide: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: world.invoke }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => {
    if (!world.isTauri)
      throw new TypeError(
        "Cannot read properties of undefined (reading 'metadata')",
      );
    return { hide: world.hide };
  },
}));
vi.mock("../utils/runtime", () => ({ isTauri: () => world.isTauri }));

import { fsState } from "./fileSystemState.svelte";
import { hotkeyState } from "./hotkeyState.svelte";
import { uiState } from "./uiState.svelte";

const settled = () => new Promise((done) => setTimeout(done, 0));

function pressEscape() {
  return press("Escape");
}

function press(code: string) {
  const event = {
    code,
    target: null,
    defaultPrevented: false,
    preventDefault: vi.fn(),
  };
  hotkeyState.handleGlobalKeydown(event as unknown as KeyboardEvent);
  return event;
}

beforeEach(() => {
  world.isTauri = true;
  world.invoke.mockReset().mockResolvedValue(undefined);
  world.hide.mockReset();
  vi.spyOn(fsState, "isConnected", "get").mockReturnValue(true);
});

describe("Escape", () => {
  it("у застосунку ховає вікно", async () => {
    pressEscape();
    await settled();
    expect(world.invoke).toHaveBeenCalledWith("hide_window");
    expect(world.hide).not.toHaveBeenCalled();
  });

  it("команда не вдалася — вікно ховається напряму", async () => {
    world.invoke.mockRejectedValue("немає команди");
    pressEscape();
    await settled();
    expect(world.hide).toHaveBeenCalledOnce();
  });

  it("у браузері не чіпає вікна, якого немає", async () => {
    world.isTauri = false;
    world.invoke.mockRejectedValue(new TypeError("немає Tauri"));
    const event = pressEscape();
    await settled();
    expect(world.invoke).not.toHaveBeenCalled();
    expect(event.preventDefault).not.toHaveBeenCalled();
  });
});

describe("відкриті «Налаштування»", () => {
  it("клавіші застосунку не діють, доки вікно не закрито", async () => {
    uiState.openGlobalSettings();
    expect(press("KeyQ").preventDefault).not.toHaveBeenCalled();
    pressEscape();
    await settled();
    expect(world.invoke).not.toHaveBeenCalled();

    uiState.closeGlobalSettings();
    pressEscape();
    await settled();
    expect(world.invoke).toHaveBeenCalledWith("hide_window");
  });
});

describe("контекстне меню та діалог введення", () => {
  it("відкрите контекстне меню блокує гарячі клавіші й Escape", async () => {
    uiState.openContextMenu(10, 10, {
      type: "add-tab-menu",
      onAddSnippets: () => {},
      onAddKeyboard: () => {},
    });
    expect(press("KeyQ").preventDefault).not.toHaveBeenCalled();
    expect(press("Space").preventDefault).not.toHaveBeenCalled();
    pressEscape();
    await settled();
    expect(world.invoke).not.toHaveBeenCalled();

    uiState.closeContextMenu();
  });

  it("відкритий PromptModal блокує гарячі клавіші й Escape", async () => {
    uiState.openPrompt("Нова вкладка", "назва", () => {});
    expect(press("KeyQ").preventDefault).not.toHaveBeenCalled();
    expect(press("Space").preventDefault).not.toHaveBeenCalled();
    pressEscape();
    await settled();
    expect(world.invoke).not.toHaveBeenCalled();

    uiState.closePrompt();
  });
});

describe("зникла картка", () => {
  it("гаряча клавіша не копіює картку-привид", async () => {
    const tab = {
      path: "notes",
      name: "Notes",
      displayName: null,
      icon: null,
      color: null,
      hotkey: "",
      type: "snippets" as const,
      subfolders: [],
      cards: [
        {
          id: "notes/gone.txt",
          name: "gone.txt",
          displayName: null,
          fileName: "gone.txt",
          filePath: "notes/gone.txt",
          content: "ФАЙЛ НЕ ЗНАЙДЕНО",
          extension: ".txt",
          hotkey: "KeyQ",
          icon: null,
          color: null,
          borderColor: null,
          strikethrough: [],
          subfolder: null,
          size: 0,
          lastModified: 0,
          isMissing: true,
        },
      ],
    };
    vi.spyOn(fsState, "tabs", "get").mockReturnValue([tab]);
    uiState.selectTab(0, 1, "snippets");

    const handled = await hotkeyState.copyCardByHotkey("KeyQ");
    expect(handled).toBe(false);
  });
});

describe("showFlash", () => {
  it("повторний спалах скасовує попередній таймер", () => {
    vi.useFakeTimers();
    try {
      uiState.showFlash("a.txt");
      vi.advanceTimersByTime(300);
      uiState.showFlash("b.txt");
      vi.advanceTimersByTime(150);
      expect(uiState.flashingCardPath).toBe("b.txt");
      vi.advanceTimersByTime(300);
      expect(uiState.flashingCardPath).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });
});

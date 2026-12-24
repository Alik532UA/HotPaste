import { beforeEach, describe, expect, it, vi } from "vitest";

const tauri = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: tauri.invoke }));

const saved = vi.hoisted(() => new Map<string, string>());
vi.mock("../services/storage", () => ({
  storage: {
    get: (key: string) => saved.get(key) ?? null,
    set: (key: string, value: string) => saved.set(key, value),
  },
}));

const savedKey = () =>
  JSON.parse(saved.get("hotpaste-config") ?? "{}").triggerKey;

/** Стан читається зі сховища один раз, тож кожен тест бере його заново. */
async function start(triggerKey?: string) {
  vi.resetModules();
  if (triggerKey) saved.set("hotpaste-config", JSON.stringify({ triggerKey }));
  return (await import("./configState.svelte")).configState;
}

beforeEach(() => {
  saved.clear();
  tauri.invoke.mockReset().mockResolvedValue(undefined);
});

describe("глобальна клавіша", () => {
  it("зберігається, коли гак її взяв", async () => {
    const state = await start();
    expect(await state.setTriggerKey("Ctrl+Alt+KeyQ")).toBe(true);
    expect(tauri.invoke).toHaveBeenCalledWith("restart_hook_worker_tauri", {
      vkCode: 0x51,
      useCtrl: true,
      useAlt: true,
      useShift: false,
    });
    expect(state.config.triggerKey).toBe("Ctrl+Alt+KeyQ");
    expect(savedKey()).toBe("Ctrl+Alt+KeyQ");
  });

  it("не взялась — лишається попередня", async () => {
    const state = await start("Alt+Space");
    tauri.invoke.mockRejectedValue("гак не став");
    expect(await state.setTriggerKey("Ctrl+Alt+KeyQ")).toBe(false);
    expect(state.config.triggerKey).toBe("Alt+Space");
    expect(savedKey()).toBe("Alt+Space");
  });

  it("сама літера до гака не доходить", async () => {
    const state = await start();
    expect(await state.setTriggerKey("KeyQ")).toBe(false);
    expect(tauri.invoke).not.toHaveBeenCalled();
    expect(state.config.triggerKey).toBe("Win");
  });

  it("після двох швидких змін діє остання", async () => {
    const state = await start();
    const order: number[] = [];
    tauri.invoke.mockImplementation(async (_name, { vkCode }) => {
      if (!order.length) await new Promise((done) => setTimeout(done, 20));
      order.push(vkCode);
    });
    await Promise.all([
      state.setTriggerKey("Ctrl+Alt+KeyQ"),
      state.setTriggerKey("Alt+Space"),
    ]);
    expect(order).toEqual([0x51, 0x20]);
    expect(state.config.triggerKey).toBe("Alt+Space");
  });
});

describe("глобальна клавіша на старті", () => {
  it("збережена комбінація стає", async () => {
    const state = await start("Alt+Space");
    expect(await state.syncTriggerKey()).toBe("ok");
    expect(tauri.invoke).toHaveBeenCalledOnce();
  });

  it("літера, збережена старою версією, поступається клавіші Windows", async () => {
    const state = await start("KeyQ");
    expect(await state.syncTriggerKey()).toBe("reset");
    expect(tauri.invoke).not.toHaveBeenCalled();
    expect(savedKey()).toBe("Win");
  });

  it("збій не стирає вибору людини", async () => {
    const state = await start("Alt+Space");
    tauri.invoke.mockRejectedValue("гак не став");
    expect(await state.syncTriggerKey()).toBe("failed");
    expect(savedKey()).toBe("Alt+Space");
  });
});

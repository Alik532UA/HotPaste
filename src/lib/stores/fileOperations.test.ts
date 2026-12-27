import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDisk, ROOT } from "../services/fakeDisk.testkit";
import type { HotPasteConfig } from "../types";

const world = vi.hoisted(() => ({
  disk: null as unknown as FakeDisk,
  clipboard: async (): Promise<string> => "",
  invoke: null as
    null | ((command: string, args: { path: string }) => Promise<unknown>),
}));

vi.mock("@tauri-apps/plugin-fs", () =>
  Object.fromEntries(
    [
      "exists",
      "mkdir",
      "readDir",
      "stat",
      "readFile",
      "writeFile",
      "copyFile",
      "rename",
      "remove",
    ].map((name) => [
      name,
      (...args: unknown[]) =>
        (
          world.disk.plugin as unknown as Record<
            string,
            (...args: unknown[]) => unknown
          >
        )[name](...args),
    ]),
  ),
);
vi.mock("@tauri-apps/api/path", () => ({
  documentDir: async () => "C:/Docs",
  join: async (...parts: string[]) => parts.join("/"),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (command: string, args: { path: string }) =>
    world.invoke
      ? world.invoke(command, args)
      : world.disk.invoke(command, args),
}));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  readText: () => world.clipboard(),
}));
vi.mock("../utils/runtime", async (original) => ({
  ...(await original<object>()),
  isTauri: () => true,
}));

import { fsState } from "./fileSystemState.svelte";
import { hotkeyState } from "./hotkeyState.svelte";
import { uiState } from "./uiState.svelte";

const CONFIG = "_hotpaste.json";
let toasts: string[];
let errors: string[];

const configOf = (tab: string): HotPasteConfig =>
  JSON.parse(world.disk.text(`${tab}/${CONFIG}`) ?? "{}");
const json = (config: HotPasteConfig) => JSON.stringify(config);
const card = (path: string) => {
  const found = fsState.tabs
    .flatMap((tab) => tab.cards)
    .find((c) => c.filePath === path);
  if (!found) throw new Error(`no card ${path}`);
  return found;
};
const tab = (path: string) => fsState.tabs.find((t) => t.path === path)!;

async function open(files: Record<string, string>, active = "a") {
  world.disk = new FakeDisk(files);
  uiState.selectTab(0, 0);
  await fsState.refreshTabs();
  select(active);
}
function select(path: string) {
  const index = fsState.tabs.findIndex((t) => t.path === path);
  uiState.selectTab(index, fsState.tabs.length, fsState.tabs[index].type);
}
/** Натиснути «так» і дочекатися, доки вікно закриється саме. */
async function confirmAll() {
  uiState.confirmActionStep();
  await new Promise((done) => setTimeout(done, 150));
}

beforeEach(() => {
  toasts = [];
  errors = [];
  world.invoke = null;
  vi.spyOn(uiState, "showToast").mockImplementation((text, kind) => {
    toasts.push(text);
    if (kind === "error") errors.push(text);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("порядок карток", () => {
  it("зберігається у вкладці, яку міняли, а не в тій, на яку перейшли", async () => {
    await open({ "a/1.txt": "1", "a/2.txt": "2", "b/3.txt": "3" });
    vi.useFakeTimers();
    fsState.moveCard(0, 1);
    vi.advanceTimersByTime(100);
    select("b");
    await vi.advanceTimersByTimeAsync(1000);
    vi.useRealTimers();

    expect(configOf("a").tab?.order).toEqual(["2.txt", "1.txt"]);
    expect(world.disk.text(`b/${CONFIG}`)).toBeUndefined();
  });

  it("у підпапках переживає перечитування", async () => {
    await open({ "a/x/n.txt": "1", "a/y/n.txt": "2" });
    fsState.moveCard(0, 1);
    await fsState.refreshTabs();
    expect(tab("a").cards.map((c) => c.filePath)).toEqual([
      "a/y/n.txt",
      "a/x/n.txt",
    ]);
  });

  it("старий запис із самими іменами досі діє", async () => {
    await open({
      "a/x/1.txt": "1",
      "a/x/2.txt": "2",
      [`a/${CONFIG}`]: json({ tab: { order: ["2.txt", "1.txt"] } }),
    });
    expect(tab("a").cards.map((c) => c.fileName)).toEqual(["2.txt", "1.txt"]);
  });
});

describe("непрочитані налаштування не затираються", () => {
  const broken = '{"cards": {"1.txt": {"hotkey"';

  it.each([
    ["зберегти", () => fsState.saveCurrentTabConfig()],
    ["видалити", () => fsState.deleteCard(card("a/1.txt")).then(confirmAll)],
    ["перенести", () => fsState.moveCardToTab(card("a/1.txt"), "b")],
    ["у папку", () => fsState.moveCardToFolder(card("a/1.txt"), "sub")],
    ["дублювати", () => fsState.duplicateCard(card("a/1.txt"))],
    [
      "перейменувати",
      () => fsState.renamePhysicalFile(card("a/1.txt"), "9.txt"),
    ],
    ["вкладку", () => fsState.duplicateTab(tab("a"))],
  ])("%s", async (_name, act) => {
    await open({ "a/1.txt": "1", "b/2.txt": "2", [`a/${CONFIG}`]: broken });
    toasts = [];
    await act();

    expect(world.disk.text(`a/${CONFIG}`)).toBe(broken);
    expect(world.disk.text("a/1.txt")).toBe("1");
    expect(
      world.disk.files().filter((file) => !file.includes(".broken-")),
    ).toEqual([`a/${CONFIG}`, "a/1.txt", "b/2.txt"].sort());
    expect(toasts.at(-1)).toContain("пошкоджено");
  });
});

describe("дії з файлами", () => {
  it("картка переходить у папку разом із налаштуваннями", async () => {
    await open({
      "a/1.txt": "1",
      "a/sub/1.txt": "чужий",
      [`a/${CONFIG}`]: json({ cards: { "1.txt": { color: "red" } } }),
    });
    await fsState.moveCardToFolder(card("a/1.txt"), "sub");

    expect(world.disk.text("a/sub/1.txt")).toBe("чужий");
    expect(world.disk.text("a/sub/1 (2).txt")).toBe("1");
    expect(configOf("a").cards?.["sub/1 (2).txt"].color).toBe("red");
    expect(configOf("a").cards?.["1.txt"]).toBeUndefined();

    await fsState.moveCardToFolder(card("a/sub/1 (2).txt"), null);
    expect(world.disk.text("a/1 (2).txt")).toBe("1");
  });

  it("картка переходить у вкладку під справжнім новим іменем", async () => {
    await open({
      "a/sub/1.txt": "1",
      "b/1.txt": "чужий",
      [`a/${CONFIG}`]: json({
        cards: { "sub/1.txt": { color: "red" } },
      }),
    });
    await fsState.moveCardToTab(card("a/sub/1.txt"), "b");
    expect(world.disk.text("b/1.txt")).toBe("чужий");
    expect(configOf("b").cards?.["1 (2).txt"].color).toBe("red");
    expect(configOf("a").cards).toEqual({});
  });

  it("вкладка дублюється з підпапками й налаштуваннями", async () => {
    const files = {
      "a/1.txt": "1",
      "a/2.txt": "2",
      "a/sub/3.txt": "3",
      [`a/${CONFIG}`]: json({ cards: { "1.txt": { color: "red" } } }),
    };
    await open(files);
    await fsState.duplicateTab(tab("a"));
    await fsState.duplicateTab(tab("a"));
    for (const copy of ["a_copy", "a_copy (2)"]) {
      expect(world.disk.text(`${copy}/1.txt`)).toBe("1");
      expect(world.disk.text(`${copy}/2.txt`)).toBe("2");
      expect(world.disk.text(`${copy}/sub/3.txt`)).toBe("3");
      expect(configOf(copy).cards?.["1.txt"].color).toBe("red");
    }
  });

  it("невдале дублювання прибирає лише свою теку", async () => {
    await open({ "a/1.txt": "1", "a/2.txt": "2", "a_copy/old.txt": "чуже" });
    world.disk.busy.add("a/2.txt");
    await fsState.duplicateTab(tab("a"));
    expect(world.disk.files()).toEqual([
      "a/1.txt",
      "a/2.txt",
      "a_copy/old.txt",
    ]);
    expect(toasts.at(-1)).toContain("Помилка дублювання");
  });

  it("видалена картка — в кошику, а без кошика питаємо окремо", async () => {
    await open({ "a/1.txt": "1", "a/2.txt": "2" });
    await fsState.deleteCard(card("a/1.txt"));
    expect(uiState.activeActionConfirmation?.message).toContain("в кошик");
    await confirmAll();
    expect(world.disk.trash).toEqual(["a/1.txt"]);

    world.disk.trashAvailable = false;
    await fsState.deleteCard(card("a/2.txt"));
    await confirmAll();
    expect(world.disk.text("a/2.txt")).toBe("2");
    expect(uiState.activeActionConfirmation?.message).toContain("назавжди");
    await confirmAll();
    expect(world.disk.text("a/2.txt")).toBeUndefined();
  });
});

describe("непрочитані файли", () => {
  const entry = {
    color: "red",
    strikethrough: [],
    fingerprint: { size: 777, lastModified: 5 },
  };
  const saved = {
    "2.txt": entry,
    "sub/3.txt": entry,
  };
  const files = {
    "a/1.txt": "1",
    "a/2.txt": "2",
    "a/sub/3.txt": "3",
    "a/4.txt": "4",
    [`a/${CONFIG}`]: json({
      tab: { order: ["4.txt", "2.txt", "sub/3.txt", "1.txt"] },
      cards: saved,
    }),
  };
  async function openBusy() {
    world.disk = new FakeDisk(files);
    world.disk.busy.add("a/2.txt").add("a/sub");
    uiState.selectTab(0, 0);
    await fsState.refreshTabs();
    select("a");
  }

  it("решта видима, а непрочитане назване й не вважається зниклим", async () => {
    await openBusy();
    expect(tab("a").cards.map((c) => c.fileName)).toEqual(["4.txt", "1.txt"]);
    expect(tab("a").unreadable).toEqual(["2.txt", "sub"]);
    expect(toasts.at(-1)).toBe("Не прочитано: a/2.txt, a/sub");
  });

  it("збереження вкладки не губить їхніх налаштувань і місця", async () => {
    await openBusy();
    fsState.moveCard(0, 1);
    await fsState.saveCurrentTabConfig();
    expect(configOf("a").cards).toMatchObject(saved);
    expect(configOf("a").tab?.order).toEqual([
      "1.txt",
      "2.txt",
      "sub/3.txt",
      "4.txt",
    ]);
  });

  it("нова картка не лягає поверх непрочитаного файлу", async () => {
    await openBusy();
    fsState.startNewCardCreation();
    await fsState.saveCard(
      tab("a").cards.find((c) => c.isNewMock)!,
      "2",
    );
    expect(world.disk.text("a/2.txt")).toBe("2");
    expect(world.disk.text("a/2_v2.txt")).toBe("2");
  });

  it("неповна копія вкладки не створюється", async () => {
    await openBusy();
    await fsState.duplicateTab(tab("a"));
    expect(world.disk.files().filter((f) => f.startsWith("a_"))).toEqual([]);
  });

  it("недоступна вся тека — вкладки на екрані лишаються", async () => {
    await open({ "a/1.txt": "1" });
    vi.spyOn(world.disk.plugin, "readDir").mockRejectedValue("немає диска");
    await fsState.refreshTabs();
    expect(fsState.tabs.map((t) => t.path)).toEqual(["a"]);
    expect(toasts).toContain("Не вдалося прочитати папку!");
  });
});

describe("файл перейменували поза застосунком", () => {
  /** Як у провіднику: дата й розмір лишаються. */
  const rename = (from: string, to: string) =>
    world.disk.rename(`${ROOT}/${from}`, `${ROOT}/${to}`);
  const colored = async () => {
    await fsState.updateCardSettings(card("a/1.txt"), { color: "red" });
  };

  it("після правки картки він упізнається", async () => {
    await open({ "a/1.txt": "1" });
    await colored();
    await fsState.saveCard(card("a/1.txt"), "довший текст");
    rename("a/1.txt", "a/9.txt");
    await fsState.refreshTabs();
    expect(tab("a").cards).toHaveLength(1);
    expect(card("a/9.txt").color).toBe("red");
  });

  it("після перенесення в папку теж", async () => {
    await open({ "a/1.txt": "1" });
    await colored();
    await fsState.moveCardToFolder(card("a/1.txt"), "sub");
    rename("a/sub/1.txt", "a/sub/9.txt");
    await fsState.refreshTabs();
    expect(card("a/sub/9.txt").color).toBe("red");
  });

  const entry = (size: number) => ({
    color: "red",
    strikethrough: [],
    fingerprint: { size, lastModified: 5 },
  });
  async function unpacked(
    cards: HotPasteConfig["cards"],
    files: Record<string, string>,
  ) {
    world.disk = new FakeDisk({ [`a/${CONFIG}`]: json({ cards }) });
    for (const [path, text] of Object.entries(files))
      world.disk.put(path, text, 5);
    uiState.selectTab(0, 0);
    await fsState.refreshTabs();
    return tab("a").cards.map((c) => [c.fileName, c.color, !!c.isMissing]);
  }

  it("сама лише дата не дає чужих налаштувань", async () => {
    expect(
      await unpacked({ "gone.txt": entry(10) }, { "a/other.txt": "1" }),
    ).toEqual([
      ["gone.txt", "red", true],
      ["other.txt", null, false],
    ]);
  });

  it("два однакові файли — не вгадуємо", async () => {
    const cards = await unpacked(
      { "gone.txt": entry(1) },
      { "a/x.txt": "1", "a/y.txt": "2" },
    );
    expect(cards).toEqual([
      ["gone.txt", "red", true],
      ["x.txt", null, false],
      ["y.txt", null, false],
    ]);
  });

  it("два однакові записи — теж", async () => {
    const cards = await unpacked(
      { "gone.txt": entry(1), "lost.txt": entry(1) },
      { "a/x.txt": "1" },
    );
    expect(cards.at(-1)).toEqual(["x.txt", null, false]);
  });
});

describe("нова назва разом із налаштуваннями", () => {
  it("вкладка", async () => {
    await open({ "a/1.txt": "1", "b/2.txt": "2" });
    await fsState.saveTabSettings(
      tab("a"),
      { displayName: "Робота", icon: "Star", color: "red" },
      "c",
    );
    expect(world.disk.text("c/1.txt")).toBe("1");
    expect(world.disk.files().filter((f) => f.startsWith("a/"))).toEqual([]);
    const saved = { displayName: "Робота", icon: "Star", color: "red" };
    expect(tab("c")).toMatchObject(saved);
    expect(configOf("c").tab).toMatchObject(saved);
    const root = JSON.parse(world.disk.text(CONFIG)!) as HotPasteConfig;
    expect(Object.keys(root.tabs!)).toEqual(["c"]);
  });

  it("зайнята назва вкладки не губить решти", async () => {
    await open({ "a/1.txt": "1", "b/2.txt": "2" });
    await fsState.saveTabSettings(tab("a"), { icon: "Star" }, "b");
    expect(toasts.at(-1)).toContain("уже є");
    await fsState.refreshTabs();
    expect(tab("a").icon).toBe("Star");
  });

  it("картка", async () => {
    await open({ "a/1.txt": "1" });
    await fsState.saveCardSettings(
      card("a/1.txt"),
      { displayName: "Адреса", color: "red" },
      "9.txt",
    );
    expect(card("a/9.txt")).toMatchObject({ name: "Адреса", color: "red" });
    expect(configOf("a").cards).toMatchObject({ "9.txt": { color: "red" } });
  });
});

describe("клавіша з вікна налаштувань картки", () => {
  it.each(["KeyZ", ""])("«%s» переживає перечитування", async (hotkey) => {
    await open({ "a/1.txt": "1", "a/2.txt": "2" });
    await fsState.saveCardSettings(card("a/1.txt"), { hotkey }, "1.txt");
    await fsState.refreshTabs();
    expect(card("a/1.txt").hotkey).toBe(hotkey);
  });

  it("незмінена автоматична клавіша не закріплюється", async () => {
    await open({ "a/1.txt": "1" });
    const { hotkey } = card("a/1.txt");
    await fsState.saveCardSettings(card("a/1.txt"), { hotkey }, "1.txt");
    expect(configOf("a").cards?.["1.txt"].hotkey).toBeUndefined();
  });
});

describe("службові теки", () => {
  it("старі записи про файли в них не стають зниклими картками", async () => {
    const entry = {
      strikethrough: [],
      fingerprint: { size: 777, lastModified: 5 },
    };
    await open({
      "a/1.txt": "1",
      "a/node_modules/x/README.md": "2",
      [`a/${CONFIG}`]: json({
        cards: { "node_modules/x/README.md": entry },
      }),
    });
    expect(tab("a").cards.map((c) => c.fileName)).toEqual(["1.txt"]);
  });

  it("назвати так вкладку не можна", async () => {
    await open({ "a/1.txt": "1" });
    await fsState.createNewTab(".нотатки");
    await fsState.renamePhysicalTab(tab("a"), "node_modules");
    expect(world.disk.files()).toEqual(["a/1.txt"]);
    expect(toasts.filter((text) => text.includes("службова"))).toHaveLength(2);
  });
});

describe("закреслені рядки", () => {
  const copied = async (path: string) => {
    let text = "";
    vi.stubGlobal("navigator", {
      clipboard: { writeText: async (value: string) => void (text = value) },
    });
    await fsState.copyCard(card(path));
    vi.unstubAllGlobals();
    return text;
  };

  it("правка картки не зсуває позначки на інший рядок", async () => {
    await open({ "a/1.txt": "хліб\nсіль\nчай" });
    fsState.toggleStrikethrough(card("a/1.txt"), 1);
    await fsState.saveCard(card("a/1.txt"), "сир\nхліб\nсіль\nчай");
    expect(await copied("a/1.txt")).toBe("сир\nхліб\nчай");

    await fsState.refreshTabs();
    expect(card("a/1.txt").strikethrough).toEqual([2]);
    expect(await copied("a/1.txt")).toBe("сир\nхліб\nчай");
  });

  it("змінений закреслений рядок знову копіюється", async () => {
    await open({ "a/1.txt": "хліб\nсіль" });
    fsState.toggleStrikethrough(card("a/1.txt"), 1);
    await fsState.saveCard(card("a/1.txt"), "хліб\nсіль морська");
    expect(await copied("a/1.txt")).toBe("хліб\nсіль морська");
    expect(configOf("a").cards?.["1.txt"].strikethrough ?? []).toEqual([]);
  });

  it("файл змінили іншою програмою — позначка йде за рядком", async () => {
    await open({ "a/1.txt": "хліб\nсіль\nчай" });
    fsState.toggleStrikethrough(card("a/1.txt"), 1);
    await fsState.saveCurrentTabConfig();
    world.disk.put("a/1.txt", "сир\nхліб\nсіль\nчай");
    await fsState.refreshTabs();
    expect(await copied("a/1.txt")).toBe("сир\nхліб\nчай");

    world.disk.put("a/1.txt", "сир\nхліб\nчай");
    await fsState.refreshTabs();
    expect(await copied("a/1.txt")).toBe("сир\nхліб\nчай");
  });
});

describe("зниклі файли", () => {
  const ghost = {
    hotkey: "KeyZ",
    displayName: "Адреса",
    strikethrough: [],
    fingerprint: { size: 777, lastModified: 5 },
  };
  const files = {
    "a/1.txt": "1",
    [`a/${CONFIG}`]: json({ cards: { "sub/gone.txt": ghost } }),
  };
  const missingCard = () => tab("a").cards.find((c) => c.isMissing)!;

  it("збереження вкладки не чіпає запису про зниклий файл", async () => {
    await open(files);
    await fsState.saveCurrentTabConfig();
    expect(configOf("a").cards?.["sub/gone.txt"]).toEqual(ghost);
  });

  it("запис про файл у підпапці прибирається", async () => {
    await open(files);
    await fsState.removeOrphanedConfig(missingCard());
    expect(configOf("a").cards?.["sub/gone.txt"]).toBeUndefined();
    expect(missingCard()).toBeUndefined();
  });

  it("запис привʼязується до наявного файлу", async () => {
    await open(files);
    await fsState.linkFileManually(missingCard(), card("a/1.txt"));
    expect(card("a/1.txt")).toMatchObject({ name: "Адреса", hotkey: "KeyZ" });
  });

  it("запису немає — помилка, а не «готово»", async () => {
    await open(files);
    const stale = missingCard();
    await fsState.removeOrphanedConfig(stale);
    toasts = [];
    await fsState.removeOrphanedConfig(stale);
    expect(toasts).toEqual(["Не вдалося змінити запис!"]);
  });
});

describe("не UTF-8", () => {
  async function openBytes(bytes: Uint8Array) {
    world.disk = new FakeDisk({ "a/1.txt": bytes });
    uiState.selectTab(0, 0);
    await fsState.refreshTabs();
  }

  it("windows-1251 зберігається у windows-1251", async () => {
    await openBytes(new Uint8Array([0xe4, 0xb3, 0xec])); // дім
    await fsState.saveCard(card("a/1.txt"), "дім і дім");
    expect(world.disk.bytes("a/1.txt")).toEqual(
      new Uint8Array([0xe4, 0xb3, 0xec, 0x20, 0xb3, 0x20, 0xe4, 0xb3, 0xec]),
    );
    await fsState.refreshTabs();
    expect(card("a/1.txt").content).toBe("дім і дім");
    expect(errors).toEqual([]);
  });

  it("знак, якого там немає, — відмова, файл цілий", async () => {
    const bytes = new Uint8Array([0xe4, 0xb3, 0xec]);
    await openBytes(bytes);
    await expect(fsState.saveCard(card("a/1.txt"), "дім 😀")).rejects.toThrow(
      "😀",
    );
    expect(world.disk.bytes("a/1.txt")).toEqual(bytes);
    expect(card("a/1.txt").content).toBe("дім");
  });

  it("збереження невідомого кодування відмовляє й не чіпає файлу", async () => {
    const bytes = new Uint8Array([0xff, 0x00, 0x81]);
    await openBytes(bytes);
    await expect(fsState.saveCard(card("a/1.txt"), "нове")).rejects.toThrow();
    expect(world.disk.bytes("a/1.txt")).toEqual(bytes);
    expect(toasts.at(-1)).toContain("не в UTF-8");
  });
});

describe("швидка вставка", () => {
  it("створює картку з буфера", async () => {
    await open({ "a/1.txt": "1" });
    world.clipboard = async () => "новий текст";
    await hotkeyState.quickPasteFromClipboard();
    expect(world.disk.text("a/новий_текст.txt")).toBe("новий текст");
  });

  it("збій збереження не видається за збій буфера", async () => {
    await open({ "a/1.txt": "1" });
    world.clipboard = async () => "новий текст";
    vi.spyOn(world.disk.plugin, "writeFile").mockRejectedValue(
      new Error("диск повний"),
    );
    await hotkeyState.quickPasteFromClipboard();
    expect(toasts).toEqual(["Помилка збереження: диск повний"]);
  });

  it("збій буфера названо буфером", async () => {
    await open({ "a/1.txt": "1" });
    world.clipboard = () => Promise.reject("немає доступу");
    await hotkeyState.quickPasteFromClipboard();
    expect(toasts).toEqual(["Помилка доступу до буфера обміну"]);
  });
});

describe("повідомлення", () => {
  it("вдала дія — не помилка, а невдала — помилка", async () => {
    await open({ "a/1.txt": "1", "a/2.txt": "2" });
    await fsState.renamePhysicalFile(card("a/1.txt"), "9.txt");
    expect(errors).toEqual([]);
    await fsState.renamePhysicalFile(card("a/9.txt"), "2.txt");
    expect(errors).toEqual(["«2.txt» уже є. Оберіть іншу назву"]);
  });
});

describe("запуск програми з клавіші", () => {
  const files = {
    [`a/${CONFIG}`]: json({
      tab: {
        type: "keyboard",
        assignments: { KeyQ: { name: "Гра", path: "C:/game.exe" } },
      },
    }),
  };

  it.each([
    ["не запустилась — вікно лишається з причиною", true],
    ["запустилась — вікно ховається", false],
  ])("%s", async (_name, fails) => {
    await open(files);
    const calls: string[] = [];
    world.invoke = async (command) => {
      calls.push(command);
      if (fails && command === "launch_program_by_path")
        return Promise.reject("немає такого файлу");
    };
    await hotkeyState.copyCardByHotkey("KeyQ");
    await vi.waitFor(() => expect(fails ? toasts : calls[1]).toBeTruthy());
    await new Promise((done) => setTimeout(done, 0));

    expect(calls.includes("hide_window")).toBe(!fails);
    expect(toasts).toEqual(
      fails
        ? ["Запускається: Гра", "«Гра»: немає такого файлу"]
        : ["Запускається: Гра"],
    );
  });
});

describe("паралельні зміни _hotpaste.json", () => {
  it("збереження розкладки не стирає assignments, доданих на диску ззовні", async () => {
    await open(
      {
        [`main/${CONFIG}`]: json({
          tab: { type: "keyboard", assignments: {} },
        }),
      },
      "main",
    );

    // Імітуємо зовнішнє оновлення (наприклад, через hotpaste-cli) поки вікно відкрите
    world.disk.put(
      `main/${CONFIG}`,
      json({
        tab: {
          type: "keyboard",
          assignments: {
            KeyT: { name: "Telegram", path: "C:/tg.lnk", type: "start" },
          },
        },
        cards: {},
      }),
    );

    const target = tab("main");
    await fsState.updateTabSettings(target, {
      keyboardLayout: {
        f1_f12: true,
        f13_f24: false,
        num_lock: false,
        navigation_pane: true,
      },
    });

    const saved = JSON.parse(world.disk.text(`main/${CONFIG}`) ?? "{}");
    expect(saved.tab.keyboardLayout.navigation_pane).toBe(true);
    expect(saved.tab.assignments.KeyT.name).toBe("Telegram");
  });

  it("updateTabAssignment додає одну клавішу, не затираючи сусідні з диска", async () => {
    await open(
      {
        [`main/${CONFIG}`]: json({
          tab: { type: "keyboard", assignments: {} },
        }),
      },
      "main",
    );

    world.disk.put(
      `main/${CONFIG}`,
      json({
        tab: {
          type: "keyboard",
          assignments: {
            KeyT: { name: "Telegram", path: "C:/tg.lnk", type: "start" },
          },
        },
        cards: {},
      }),
    );

    await fsState.updateTabAssignment("KeyG", {
      name: "Chrome",
      path: "C:/chrome.lnk",
      type: "start",
    });

    const saved = JSON.parse(world.disk.text(`main/${CONFIG}`) ?? "{}");
    expect(saved.tab.assignments.KeyT.name).toBe("Telegram");
    expect(saved.tab.assignments.KeyG.name).toBe("Chrome");
  });

  it("moveOrSwapTabAssignment переносить програму на порожню клавішу без втрати зовнішніх змін", async () => {
    await open(
      {
        [`main/${CONFIG}`]: json({
          tab: {
            type: "keyboard",
            assignments: {
              KeyG: { name: "Chrome", path: "C:/chrome.lnk", type: "start" },
            },
          },
        }),
      },
      "main",
    );

    // Зовнішня зміна на диску перед перетягуванням
    world.disk.put(
      `main/${CONFIG}`,
      json({
        tab: {
          type: "keyboard",
          assignments: {
            KeyG: { name: "Chrome", path: "C:/chrome.lnk", type: "start" },
            KeyT: { name: "Telegram", path: "C:/tg.lnk", type: "start" },
          },
        },
        cards: {},
      }),
    );

    await fsState.moveOrSwapTabAssignment("KeyG", "Comma");

    const savedTab = JSON.parse(world.disk.text(`main/${CONFIG}`) ?? "{}");
    const savedRoot = JSON.parse(world.disk.text(CONFIG) ?? "{}");
    expect(savedTab.tab.assignments.KeyG).toBeUndefined();
    expect(savedTab.tab.assignments.Comma.name).toBe("Chrome");
    expect(savedTab.tab.assignments.KeyT.name).toBe("Telegram");
    expect(savedRoot.tabs.main.assignments.Comma.name).toBe("Chrome");
    expect(savedRoot.tabs.main.assignments.KeyG).toBeUndefined();
    expect(toasts.at(-1)).toBe("Переміщено: Chrome (G → ,)");
  });

  it("moveOrSwapTabAssignment атомарно міняє місцями дві зайняті клавіші", async () => {
    await open(
      {
        [`main/${CONFIG}`]: json({
          tab: {
            type: "keyboard",
            assignments: {
              KeyG: { name: "Chrome", path: "C:/chrome.lnk", type: "start" },
              KeyC: { name: "Claude", path: "C:/claude.lnk", type: "start" },
              KeyT: { name: "Telegram", path: "C:/tg.lnk", type: "start" },
            },
          },
        }),
      },
      "main",
    );

    await fsState.moveOrSwapTabAssignment("KeyG", "KeyC");

    const savedTab = JSON.parse(world.disk.text(`main/${CONFIG}`) ?? "{}");
    const savedRoot = JSON.parse(world.disk.text(CONFIG) ?? "{}");
    expect(savedTab.tab.assignments.KeyG.name).toBe("Claude");
    expect(savedTab.tab.assignments.KeyC.name).toBe("Chrome");
    expect(savedTab.tab.assignments.KeyT.name).toBe("Telegram");
    expect(savedRoot.tabs.main.assignments.KeyG.name).toBe("Claude");
    expect(savedRoot.tabs.main.assignments.KeyC.name).toBe("Chrome");
    expect(toasts.at(-1)).toBe("Поміняно місцями: Chrome ↔ Claude");
  });

  it("moveOrSwapTabAssignment ігнорує порожнє джерело й ту саму клавішу", async () => {
    await open(
      {
        [`main/${CONFIG}`]: json({
          tab: {
            type: "keyboard",
            assignments: {
              KeyG: { name: "Chrome", path: "C:/chrome.lnk", type: "start" },
            },
          },
        }),
      },
      "main",
    );
    const writeSpy = vi.spyOn(world.disk.plugin, "writeFile");
    toasts = [];

    await fsState.moveOrSwapTabAssignment("KeyG", "KeyG");
    await fsState.moveOrSwapTabAssignment("KeyZ", "Comma");

    expect(writeSpy).not.toHaveBeenCalled();
    expect(toasts).toEqual([]);
  });

  it("moveOrSwapTabAssignment не перезаписує пошкоджений _hotpaste.json", async () => {
    await open(
      {
        [`main/${CONFIG}`]: json({
          tab: {
            type: "keyboard",
            assignments: {
              KeyG: { name: "Chrome", path: "C:/chrome.lnk", type: "start" },
            },
          },
        }),
      },
      "main",
    );

    world.disk.put(`main/${CONFIG}`, "{ broken json");
    toasts = [];

    await fsState.moveOrSwapTabAssignment("KeyG", "Comma");

    expect(world.disk.text(`main/${CONFIG}`)).toBe("{ broken json");
    expect(toasts.at(-1)).toContain("пошкоджено, тому зміни не збережено");
  });

  it("updateTabAssignment не пише displayMode при 'default', а resetTabAssignmentsDisplayMode скидає всі override", async () => {
    await open(
      {
        [`main/${CONFIG}`]: json({
          tab: {
            type: "keyboard",
            defaultDisplayMode: "both",
            assignments: {
              KeyA: {
                name: "Alpha",
                path: "C:/a.exe",
                displayMode: "icon",
              },
              KeyB: {
                name: "Beta",
                path: "C:/b.exe",
                displayMode: "text",
              },
              KeyC: {
                name: "Gamma",
                path: "C:/c.exe",
              },
            },
          },
        }),
      },
      "main",
    );

    await fsState.updateTabAssignment("KeyD", {
      name: "Delta",
      path: "C:/d.exe",
      type: "start",
      displayMode: "default",
    });

    const afterAdd = JSON.parse(world.disk.text(`main/${CONFIG}`) ?? "{}");
    expect(afterAdd.tab.assignments.KeyD.displayMode).toBeUndefined();

    const resetCount = await fsState.resetTabAssignmentsDisplayMode(
      tab("main"),
    );
    expect(resetCount).toBe(2);

    const savedTab = JSON.parse(world.disk.text(`main/${CONFIG}`) ?? "{}");
    const savedRoot = JSON.parse(world.disk.text(CONFIG) ?? "{}");
    expect(savedTab.tab.assignments.KeyA.displayMode).toBeUndefined();
    expect(savedTab.tab.assignments.KeyB.displayMode).toBeUndefined();
    expect(savedTab.tab.assignments.KeyC.name).toBe("Gamma");
    expect(savedRoot.tabs.main.assignments.KeyA.displayMode).toBeUndefined();
    expect(toasts.at(-1)).toBe("Скинуто 2 клавіш до режиму за замовчуванням");
  });

  it("updateTabSettings зберігає defaultDisplayMode без стирання assignments", async () => {
    await open(
      {
        [`main/${CONFIG}`]: json({
          tab: {
            type: "keyboard",
            assignments: {
              KeyG: { name: "Chrome", path: "C:/chrome.lnk", type: "start" },
            },
          },
        }),
      },
      "main",
    );

    await fsState.updateTabSettings(tab("main"), {
      defaultDisplayMode: "icon",
    });

    const savedTab = JSON.parse(world.disk.text(`main/${CONFIG}`) ?? "{}");
    const savedRoot = JSON.parse(world.disk.text(CONFIG) ?? "{}");
    expect(savedTab.tab.defaultDisplayMode).toBe("icon");
    expect(savedRoot.tabs.main.defaultDisplayMode).toBe("icon");
    expect(savedTab.tab.assignments.KeyG.name).toBe("Chrome");
  });

  it("нульова вкладка keyboard стартує у мінімальному режимі, а перемикання на snippets розгортає", async () => {
    await open(
      {
        [`a_kb/${CONFIG}`]: json({ tab: { type: "keyboard" } }),
        "b_notes/note.txt": "привіт",
      },
      "a_kb",
    );

    expect(uiState.activeTabIndex).toBe(0);
    expect(uiState.isMinimalMode).toBe(true);

    // Ручне розгортання пробілом не скидається під час refreshTabs
    uiState.toggleMinimalMode();
    expect(uiState.isMinimalMode).toBe(false);
    await fsState.refreshTabs();
    expect(uiState.isMinimalMode).toBe(false);

    // Перехід на вкладку з нотатками відкриває повний режим
    uiState.selectTab(1, fsState.tabs.length, fsState.tabs[1].type);
    expect(uiState.isMinimalMode).toBe(false);

    // Повернення на клавіатуру знову вмикає мінімальний режим
    uiState.selectTab(0, fsState.tabs.length, fsState.tabs[0].type);
    expect(uiState.isMinimalMode).toBe(true);
  });
});

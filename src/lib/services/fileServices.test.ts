import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDisk, ROOT } from "./fakeDisk.testkit";

const world = vi.hoisted(() => ({
  disk: null as unknown as FakeDisk,
  tauri: false,
  picked: null as string | null,
  openOptions: null as Record<string, unknown> | null,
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
  dirname: async (path: string) => path.slice(0, path.lastIndexOf("/")),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (command: string, args: { path: string }) =>
    world.disk.invoke(command, args),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: async (options: Record<string, unknown>) => {
    world.openOptions = options;
    return world.picked;
  },
}));
vi.mock("../utils/runtime", async (original) => ({
  ...(await original<object>()),
  isTauri: () => world.tauri,
}));
vi.mock("./directoryHandleStore", () => ({
  saveDirectoryHandle: async () => {},
  loadDirectoryHandle: async () => null,
  clearDirectoryHandle: async () => {},
}));

import { createFileSystemService } from "./fileSystem";
import {
  ConfigUnreadableError,
  NameTakenError,
  NoTrashError,
} from "./configFile";

const CONFIG = "_hotpaste.json";

async function service(kind: "tauri" | "browser", files = {}) {
  world.disk = new FakeDisk(files);
  world.tauri = kind === "tauri";
  const fs = createFileSystemService();
  if (kind === "browser") {
    vi.stubGlobal("window", {
      showDirectoryPicker: async () => world.disk.handle(),
    });
    await fs.requestAccess();
  }
  return fs;
}

beforeEach(() => {
  const saved = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
      removeItem: (key: string) => saved.delete(key),
    },
  });
  world.openOptions = null;
});

describe.each(["tauri", "browser"] as const)("файлова служба: %s", (kind) => {
  it("немає файлу налаштувань — порожні налаштування", async () => {
    const fs = await service(kind, { "a/note.txt": "1" });
    expect(await fs.readConfig("a")).toEqual({ tab: {}, cards: {} });
  });

  it.each([
    ["зіпсований JSON", '{"cards": {'],
    ["поле не за схемою", '{"cards":{"note.txt":{"hotkey":5}}}'],
  ])("%s — виняток і копія, а не порожнеча", async (_name, text) => {
    const fs = await service(kind, { [`a/${CONFIG}`]: text });
    await expect(fs.readConfig("a")).rejects.toThrow(ConfigUnreadableError);
    await expect(fs.readConfig("a")).rejects.toThrow(ConfigUnreadableError);

    expect(world.disk.text(`a/${CONFIG}`)).toBe(text);
    const copies = world.disk.files().filter((f) => f.includes(".broken-"));
    expect(copies).toHaveLength(1);
    expect(world.disk.text(copies[0])).toBe(text);
  });

  it("зайнятий файл — виняток без копії", async () => {
    const fs = await service(kind, { [`a/${CONFIG}`]: "{}" });
    world.disk.busy.add(`a/${CONFIG}`);
    await expect(fs.readConfig("a")).rejects.toThrow(ConfigUnreadableError);
    expect(world.disk.files()).toEqual([`a/${CONFIG}`]);
  });

  it("зіпсовані налаштування однієї вкладки не ховають решти", async () => {
    const fs = await service(kind, {
      [`a/${CONFIG}`]: "{",
      "a/one.txt": "1",
      "b/two.txt": "2",
    });
    const tabs = await fs.readDirectory();
    expect(tabs.map((t) => [t.path, t.cards.length])).toEqual([
      ["a", 1],
      ["b", 1],
    ]);
  });

  it("непрочитані файл і тека не ховають решти", async () => {
    const fs = await service(kind, {
      "a/one.txt": "1",
      "a/busy.txt": "2",
      "a/sub/three.txt": "3",
      "b/four.txt": "4",
      "c/five.txt": "5",
      "root.txt": "6",
    });
    for (const path of ["a/busy.txt", "a/sub", "b", "root.txt"])
      world.disk.busy.add(path);

    const tabs = await fs.readDirectory();
    expect(
      tabs.map((t) => [t.path, t.cards.map((c) => c.fileName), t.unreadable]),
    ).toEqual([
      ["__root__", [], ["root.txt"]],
      ["a", ["one.txt"], ["busy.txt", "sub"]],
      ["b", [], [""]],
      ["c", ["five.txt"], []],
    ]);
  });

  it("службові теки — не вкладки, а звичайні лишаються", async () => {
    const fs = await service(kind, {
      ".git/note.txt": "1",
      ".assets/icons/x.png": "1",
      "node_modules/pkg/README.md": "1",
      "code/main.js": "1",
      "keys/run.lnk": "1",
      [`keys/${CONFIG}`]: '{"tab":{"type":"keyboard"}}',
      "listed/main.js": "1",
      [CONFIG]: '{"tabs":{"listed":{"icon":"Star"}}}',
      "texts/one.txt": "1",
      "texts/photo.png": "1",
      "texts/node_modules/pkg/README.md": "1",
    });
    world.disk.mkdir(`${ROOT}/empty`);

    const tabs = await fs.readDirectory();
    expect(tabs.map((t) => t.path)).toEqual([
      "empty",
      "keys",
      "listed",
      "texts",
    ]);
    expect(tabs[3].cards.map((c) => c.fileName)).toEqual(["one.txt"]);
    expect(tabs[3].subfolders).toEqual([]);
  });

  it("вкладки без номера стають після впорядкованих, за назвою", async () => {
    const fs = await service(kind, {
      "a/1.txt": "1",
      "b/1.txt": "1",
      "c/1.txt": "1",
      "d/1.txt": "1",
      [CONFIG]: '{"tab":{"tabOrder":["d","gone","b"]}}',
    });
    const tabs = await fs.readDirectory();
    expect(tabs.map((t) => t.path)).toEqual(["d", "b", "a", "c"]);
  });

  it("запис налаштувань читається назад і не лишає тимчасового файлу", async () => {
    const fs = await service(kind, { "a/note.txt": "1" });
    await fs.writeConfig("a", { cards: { "note.txt": { hotkey: "KeyQ" } } });
    expect((await fs.readConfig("a")).cards?.["note.txt"].hotkey).toBe("KeyQ");
    expect(world.disk.files()).toEqual([`a/${CONFIG}`, "a/note.txt"]);
  });

  it("переміщення в теку з таким іменем лишає обидва файли", async () => {
    const fs = await service(kind, { "a/note.txt": "A", "b/note.txt": "B" });
    expect(await fs.moveFile("a/note.txt", "b")).toBe("note (2).txt");
    expect(world.disk.files()).toEqual(["b/note (2).txt", "b/note.txt"]);
    expect(world.disk.text("b/note.txt")).toBe("B");
    expect(world.disk.text("b/note (2).txt")).toBe("A");
  });

  it("переміщення в корінь і в підпапку", async () => {
    const fs = await service(kind, { "a/x.txt": "X", "a/sub/y.txt": "Y" });
    await fs.moveFile("a/x.txt", "a/sub");
    await fs.moveFile("a/sub/y.txt", "__root__");
    expect(world.disk.files()).toEqual(["a/sub/x.txt", "y.txt"]);
  });

  it("друга копія не затирає першої", async () => {
    const fs = await service(kind, { "a/n.txt": "1" });
    expect(await fs.copyFile("a/n.txt", "n_copy.txt")).toBe("n_copy.txt");
    world.disk.put("a/n_copy.txt", "правлена");
    expect(await fs.copyFile("a/n.txt", "n_copy.txt")).toBe("n_copy (2).txt");
    expect(world.disk.text("a/n_copy.txt")).toBe("правлена");
  });

  it("перейменування на зайняте імʼя — відмова, обидва цілі", async () => {
    const fs = await service(kind, { "a/x.txt": "X", "a/y.txt": "Y" });
    await expect(fs.renameFile("a/x.txt", "y.txt")).rejects.toThrow(
      NameTakenError,
    );
    expect(world.disk.text("a/x.txt")).toBe("X");
    expect(world.disk.text("a/y.txt")).toBe("Y");
  });

  it("змінити лише регістр літер можна", async () => {
    const fs = await service(kind, { "a/Note.txt": "X" });
    await fs.renameFile("a/Note.txt", "note.txt");
    expect(world.disk.files()).toEqual(["a/note.txt"]);
    expect(world.disk.text("a/note.txt")).toBe("X");
  });
});

describe.each(["tauri", "browser"] as const)("не UTF-8: %s", (kind) => {
  /** «Привіт» у windows-1251. */
  const cp1251 = new Uint8Array([0xcf, 0xf0, 0xe8, 0xe2, 0xb3, 0xf2]);
  const unknown = new Uint8Array([0xff, 0x00, 0x81]);

  it("windows-1251 читається, невідоме — лише для читання", async () => {
    const fs = await service(kind, {
      "a/1.txt": cp1251,
      "a/2.txt": "Привіт",
      "a/3.txt": unknown,
    });
    const [{ cards }] = await fs.readDirectory();
    expect(
      Object.fromEntries(
        cards.map((c) => [c.fileName, c.notUtf8 ? "readonly" : c.content]),
      ),
    ).toEqual({ "1.txt": "Привіт", "2.txt": "Привіт", "3.txt": "readonly" });
  });

  it("перейменування, копія й перенесення лишають ті самі байти", async () => {
    const fs = await service(kind, { "a/old.txt": cp1251, "b/x.txt": "1" });
    await fs.renameFile("a/old.txt", "new.txt");
    await fs.renameFile("a/new.txt", "New.txt");
    await fs.copyFile("a/New.txt", "copy.txt");
    await fs.moveFile("a/New.txt", "b");
    expect(world.disk.bytes("a/copy.txt")).toEqual(cp1251);
    expect(world.disk.bytes("b/New.txt")).toEqual(cp1251);
  });

  it("налаштування не переписуються", async () => {
    const text = new Uint8Array([
      ...new TextEncoder().encode('{"cards":{"'),
      ...cp1251,
      ...new TextEncoder().encode('":{}}}'),
    ]);
    const fs = await service(kind, { [`a/${CONFIG}`]: text });
    await expect(fs.readConfig("a")).rejects.toThrow("не в UTF-8");
    expect(world.disk.files()).toEqual([`a/${CONFIG}`]);
  });
});

describe("лише застосунок", () => {
  it("видалене лягає в кошик", async () => {
    const fs = await service("tauri", { "a/x.txt": "X", "b/y.txt": "Y" });
    await fs.deleteFile("a/x.txt");
    await fs.deleteDirectory("b");
    expect(world.disk.trash).toEqual(["a/x.txt", "b"]);
  });

  it("кошика немає — файл цілий, доки не дозволять назавжди", async () => {
    const fs = await service("tauri", { "a/x.txt": "X" });
    world.disk.trashAvailable = false;
    await expect(fs.deleteFile("a/x.txt")).rejects.toThrow(NoTrashError);
    expect(world.disk.text("a/x.txt")).toBe("X");
    await fs.deleteFile("a/x.txt", true);
    expect(world.disk.files()).toEqual([]);
  });

  it("зайнята назва теки не дає її перейменувати", async () => {
    const fs = await service("tauri", { "a/x.txt": "X", "b/y.txt": "Y" });
    await expect(fs.renameDirectory("a", "b")).rejects.toThrow(NameTakenError);
    expect(world.disk.files()).toEqual(["a/x.txt", "b/y.txt"]);
  });

  it("обрана тека: з підпапками і переживає перезапуск", async () => {
    const first = await service("tauri");
    world.disk.mkdir("D:/Snippets");
    world.picked = "D:/Snippets";
    expect(await first.requestAccess()).toBe(true);
    expect(world.openOptions?.recursive).toBe(true);

    const afterRestart = createFileSystemService();
    expect(await afterRestart.tryRestoreAccess()).toBe("granted");
    expect(afterRestart.getRootName()).toBe("Snippets");
  });

  it("обраної теки зараз немає — питаємо, а не показуємо стандартну", async () => {
    const first = await service("tauri");
    world.picked = "E:/Stick";
    await first.requestAccess();

    const afterRestart = createFileSystemService();
    expect(await afterRestart.tryRestoreAccess()).toBe("needs-gesture");
    expect(afterRestart.pendingRootName()).toBe("Stick");

    world.disk.mkdir("E:/Stick");
    expect(await afterRestart.restoreAccessWithGesture()).toBe(true);
    expect(afterRestart.getRootName()).toBe("Stick");
  });

  it("нічого не обирали — стандартна тека", async () => {
    const fs = await service("tauri");
    expect(await fs.tryRestoreAccess()).toBe("granted");
    expect(fs.getRootName()).toBe("Documents/HotPaste");
    expect(ROOT).toContain("HotPaste");
  });
});

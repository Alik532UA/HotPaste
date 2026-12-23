/**
 * ДИСК У ПАМ'ЯТІ з двома входами: як плагін `fs` застосунку і як дескриптор теки
 * браузера. Обидві служби проходять ті самі перевірки на тому самому вмісті.
 *
 * Як справжні: `rename` і `writeFile` пишуть поверх МОВЧКИ, регістр літер в
 * іменах не розрізняється, запис у неіснуючу теку падає.
 */
export const ROOT = "C:/Docs/HotPaste";

const missing = (path: string) =>
  Object.assign(new Error(`not found: ${path}`), { name: "NotFoundError" });

export class FakeDisk {
  /** Нижній регістр → справжній шлях; `null` — тека. */
  private nodes = new Map<string, { path: string; text: string | null }>();
  /** Шляхи, читання яких падає: зайнятий файл або тека без дозволу. */
  busy = new Set<string>();
  trash: string[] = [];
  trashAvailable = true;

  constructor(files: Record<string, string> = {}) {
    this.mkdir(ROOT);
    for (const [path, text] of Object.entries(files)) this.put(path, text);
  }

  /** Шлях відносно кореня. */
  put(path: string, text: string): void {
    const full = `${ROOT}/${path}`;
    this.mkdir(full.slice(0, full.lastIndexOf("/")));
    this.write(full, text);
  }

  text(path: string): string | undefined {
    return this.nodes.get(`${ROOT}/${path}`.toLowerCase())?.text ?? undefined;
  }

  /** Усі файли відносно кореня. */
  files(): string[] {
    return [...this.nodes.values()]
      .filter((node) => node.text !== null)
      .map((node) => node.path.slice(ROOT.length + 1))
      .sort();
  }

  has(full: string): boolean {
    return this.nodes.has(full.toLowerCase());
  }

  isDirectory(full: string): boolean {
    return this.nodes.get(full.toLowerCase())?.text === null;
  }

  mkdir(full: string): void {
    const parts = full.split("/");
    for (let i = 1; i <= parts.length; i++) {
      const path = parts.slice(0, i).join("/");
      if (!this.has(path))
        this.nodes.set(path.toLowerCase(), { path, text: null });
    }
  }

  read(full: string): string {
    if (this.busy.has(full.slice(ROOT.length + 1)))
      throw new Error("os error 32");
    const node = this.nodes.get(full.toLowerCase());
    if (node?.text == null) throw missing(full);
    return node.text;
  }

  write(full: string, text: string): void {
    if (!this.isDirectory(full.slice(0, full.lastIndexOf("/"))))
      throw missing(full);
    const path = this.nodes.get(full.toLowerCase())?.path ?? full;
    this.nodes.set(full.toLowerCase(), { path, text });
  }

  remove(full: string): void {
    if (!this.has(full)) throw missing(full);
    const key = full.toLowerCase();
    for (const other of [...this.nodes.keys()])
      if (other === key || other.startsWith(`${key}/`))
        this.nodes.delete(other);
  }

  rename(from: string, to: string): void {
    if (!this.has(from)) throw missing(from);
    if (!this.isDirectory(to.slice(0, to.lastIndexOf("/")))) throw missing(to);
    const key = from.toLowerCase();
    const moved = [...this.nodes.entries()].filter(
      ([other]) => other === key || other.startsWith(`${key}/`),
    );
    for (const [other] of moved) this.nodes.delete(other);
    for (const [, node] of moved) {
      const path = to + node.path.slice(from.length);
      this.nodes.set(path.toLowerCase(), { path, text: node.text });
    }
  }

  children(full: string): { name: string; path: string; isFile: boolean }[] {
    if (this.busy.has(full.slice(ROOT.length + 1)))
      throw new Error("os error 5");
    const prefix = `${full.toLowerCase()}/`;
    return [...this.nodes.entries()]
      .filter(
        ([key]) =>
          key.startsWith(prefix) && !key.slice(prefix.length).includes("/"),
      )
      .map(([, node]) => ({
        name: node.path.slice(prefix.length),
        path: node.path,
        isFile: node.text !== null,
      }));
  }

  /** Те, що експортує `@tauri-apps/plugin-fs`. */
  readonly plugin = {
    exists: async (path: string) => this.has(path),
    mkdir: async (path: string) => this.mkdir(path),
    readDir: async (path: string) =>
      this.children(path).map(({ name, isFile }) => ({
        name,
        isFile,
        isDirectory: !isFile,
      })),
    stat: async (path: string) => ({
      size: this.read(path).length,
      mtime: new Date(1000),
    }),
    readFile: async (path: string) => new TextEncoder().encode(this.read(path)),
    writeFile: async (path: string, data: Uint8Array) =>
      this.write(path, new TextDecoder().decode(data)),
    copyFile: async (from: string, to: string) =>
      this.write(to, this.read(from)),
    rename: async (from: string, to: string) => this.rename(from, to),
    remove: async (path: string) => this.remove(path),
  };

  /** `invoke` застосунку: з усіх команд потрібен лише кошик. */
  readonly invoke = async (command: string, args: { path: string }) => {
    if (command !== "move_to_trash") throw new Error(`unknown ${command}`);
    // Відмова команди Rust приходить рядком, а не `Error`.
    if (!this.trashAvailable) return Promise.reject("no-trash");
    this.remove(args.path);
    this.trash.push(args.path.slice(ROOT.length + 1));
  };

  /** Те, що повертає `showDirectoryPicker()`. */
  handle(full = ROOT): FileSystemDirectoryHandle {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const disk = this;
    const at = (name: string) => `${full}/${name}`;
    const mismatch = () =>
      Object.assign(new Error("mismatch"), { name: "TypeMismatchError" });
    return {
      kind: "directory",
      name: full.split("/").pop(),
      async *values() {
        for (const child of disk.children(full))
          yield child.isFile
            ? disk.fileHandle(child.path)
            : disk.handle(child.path);
      },
      async getDirectoryHandle(name: string, options?: { create?: boolean }) {
        if (!disk.has(at(name)) && options?.create) disk.mkdir(at(name));
        if (!disk.has(at(name))) throw missing(name);
        if (!disk.isDirectory(at(name))) throw mismatch();
        return disk.handle(at(name));
      },
      async getFileHandle(name: string, options?: { create?: boolean }) {
        if (disk.isDirectory(at(name))) throw mismatch();
        if (!disk.has(at(name)) && !options?.create) throw missing(name);
        if (!disk.has(at(name))) disk.write(at(name), "");
        return disk.fileHandle(at(name));
      },
      async removeEntry(name: string) {
        disk.remove(at(name));
      },
    } as unknown as FileSystemDirectoryHandle;
  }

  private fileHandle(full: string) {
    return {
      kind: "file",
      name: full.split("/").pop(),
      getFile: async () => {
        const text = this.read(full);
        return {
          size: text.length,
          lastModified: 1000,
          text: async () => text,
        };
      },
      createWritable: async () => ({
        write: async (text: string) => this.write(full, text),
        close: async () => {},
      }),
    };
  }
}

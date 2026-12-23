import { AppError } from "../errors";
import { HotPasteConfigSchema } from "../schemas/config";
import { CONFIG_FILENAME, type HotPasteConfig } from "../types";
import { logService } from "./logService.svelte";
import { NotUtf8Error } from "./textEncoding";

/**
 * Спільне для обох файлових служб: читання налаштувань і вільні імена.
 *
 * Дістаються до диска вони по-різному, а правила «не затерти непрочитане» й «не
 * записати поверх чужого» мусять бути одні.
 */
export interface TextDisk {
  exists(path: string): Promise<boolean>;
  readFile(path: string): Promise<string>;
  writeFile(path: string, content: string): Promise<void>;
}

/** Файл налаштувань є, але прочитати його не вийшло. Писати поверх НЕ можна. */
export class ConfigUnreadableError extends AppError {
  override name = "ConfigUnreadableError";
}

/** Файл або тека з таким іменем уже є. */
export class NameTakenError extends AppError {
  override name = "NameTakenError";
  constructor(name: string) {
    super("name-taken", `«${name}» уже є. Оберіть іншу назву`);
  }
}

/** Таку теку застосунок не показує, тож вкладка в ній зникла б. */
export class ServiceNameError extends AppError {
  override name = "ServiceNameError";
  constructor(name: string) {
    super("service-name", `«${name}» — службова назва. Оберіть іншу`);
  }
}

/** Кошика для цього диска немає: видалити можна лише назавжди. */
export class NoTrashError extends AppError {
  override name = "NoTrashError";
  constructor() {
    super("no-trash", "Для цього диска немає кошика");
  }
}

export const inDirectory = (dir: string, name: string): string =>
  dir === "__root__" || dir === "" ? `__root__/${name}` : `${dir}/${name}`;

export const configPath = (tabPath: string): string =>
  inDirectory(tabPath, CONFIG_FILENAME);

/**
 * Порожні налаштування — ЛИШЕ коли файлу немає.
 *
 * Доти порожніми ставали й зайнятий файл, і зіпсований, і той, де одне поле не
 * за схемою, а наступна дія записувала порожнечу поверх. Тепер копія лягає
 * поруч, а виняток не дає писати.
 */
export async function readConfigFile(
  disk: TextDisk,
  tabPath: string,
): Promise<HotPasteConfig> {
  const file = configPath(tabPath);
  if (!(await disk.exists(file))) return { tab: {}, cards: {} };

  let text: string;
  try {
    text = await disk.readFile(file);
  } catch (error) {
    if (error instanceof NotUtf8Error)
      throw new ConfigUnreadableError(error.code, error.message, {
        cause: error,
      });
    throw new ConfigUnreadableError(
      "config-busy",
      `Файл налаштувань ${CONFIG_FILENAME} зайнятий іншою програмою. Зміни не збережено`,
      { cause: error },
    );
  }

  try {
    return HotPasteConfigSchema.parse(JSON.parse(text)) as HotPasteConfig;
  } catch (error) {
    const copy = `${CONFIG_FILENAME.replace(/\.json$/, "")}.broken-${fingerprint(text)}.json`;
    const copyPath = inDirectory(tabPath, copy);
    if (!(await disk.exists(copyPath))) await disk.writeFile(copyPath, text);
    logService.error("Config", `Unreadable config in ${tabPath}: ${error}`);
    throw new ConfigUnreadableError(
      "config-broken",
      `Файл налаштувань ${CONFIG_FILENAME} пошкоджено, тому зміни не збережено. Копія — ${copy}. Виправте файл або видаліть його, щоб почати заново`,
      { cause: error },
    );
  }
}

/** Коротка мітка вмісту: та сама поломка дає одну копію, а не нову щоразу. */
function fingerprint(text: string): string {
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    hash = (Math.imul(hash, 31) + text.charCodeAt(i)) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** `note.txt`, `note (2).txt`, `note (3).txt`… — перше, якого в теці немає. */
export async function freeName(
  disk: Pick<TextDisk, "exists">,
  dir: string,
  name: string,
): Promise<string> {
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";

  let candidate = name;
  for (let n = 2; await disk.exists(inDirectory(dir, candidate)); n++) {
    candidate = `${base} (${n})${ext}`;
  }
  return candidate;
}

/**
 * Перейменування не сміє лягти на чужий файл. Зміна лише регістру — виняток: у
 * Windows `Note` і `note` — це той самий файл, і «вже є» каже він сам про себе.
 */
export async function assertNameFree(
  disk: Pick<TextDisk, "exists">,
  dir: string,
  oldName: string,
  newName: string,
): Promise<void> {
  if (oldName.toLowerCase() === newName.toLowerCase()) return;
  if (await disk.exists(inDirectory(dir, newName))) {
    throw new NameTakenError(newName);
  }
}

/** `вкладка/папка/файл` → тека й імʼя; тека кореня — `__root__`. */
export function splitPath(path: string): { dir: string; name: string } {
  const parts = path.split("/");
  const name = parts.pop() ?? path;
  return { dir: parts.join("/") || "__root__", name };
}

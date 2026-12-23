import { AppError } from "../errors";
import type { Card } from "../types";

/**
 * Застосунок пише лише UTF-8. Файл в іншому кодуванні читається зі знаками «�»,
 * і запис прочитаного знищив би справжній текст — тому такі файли не правимо.
 */
export class NotUtf8Error extends AppError {
  override name = "NotUtf8Error";
  constructor(fileName: string) {
    super("not-utf8", `«${fileName}» не в UTF-8. Перезбережіть його в UTF-8`);
  }
}

/** Точний текст або виняток: для того, що потім запишеться назад. */
export function decodeStrict(bytes: BufferSource, fileName: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new NotUtf8Error(fileName);
  }
}

/** Текст для показу: пошкоджений позначено, щоб його не записали. */
export function decodeForCard(
  bytes: BufferSource,
): Pick<Card, "content" | "notUtf8"> {
  try {
    return { content: decodeStrict(bytes, "") };
  } catch {
    return { content: new TextDecoder().decode(bytes), notUtf8: true };
  }
}

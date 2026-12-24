import { AppError } from "../errors";
import type { Card } from "../types";

/**
 * Файли карток бувають не лише в UTF-8. Правило одне: у файл іде тільки те, що
 * прочитається назад тим самим текстом і в тому самому кодуванні. Інакше — відмова.
 */

/** Кодування не впізнано або писати в ньому не вміємо: лише читати. */
export class NotUtf8Error extends AppError {
  override name = "NotUtf8Error";
  constructor(fileName: string) {
    super(
      "not-utf8",
      `«${fileName}» не в UTF-8, тож лише для читання. Щоб правити, перезбережіть його в UTF-8`,
    );
  }
}

/** Новий текст не вміщується в старе кодування файлу. */
export class UnencodableError extends AppError {
  override name = "UnencodableError";
  constructor(fileName: string, sign: string | undefined) {
    super(
      "unencodable",
      `«${fileName}» у windows-1251, ${sign ? `а знака «${sign}» там немає` : "і цей текст там зіпсується"}. Перезбережіть файл в UTF-8`,
    );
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

type DecodedText = Pick<Card, "content" | "encoding" | "notUtf8">;

/** Текст картки. `notUtf8` — записувати не можна. */
export function decodeForCard(
  bytes: Uint8Array<ArrayBuffer> | ArrayBuffer,
): DecodedText {
  try {
    return { content: decodeStrict(bytes, "") };
  } catch {
    // Далі — здогади за вмістом.
  }
  const [first, second] = new Uint8Array(bytes);
  if (first === 0xff && second === 0xfe)
    return { content: decode("utf-16le", bytes), notUtf8: true };
  if (first === 0xfe && second === 0xff)
    return { content: decode("utf-16be", bytes), notUtf8: true };

  const cyrillic = decode("windows-1251", bytes);
  if (looksCyrillic(cyrillic))
    return { content: cyrillic, encoding: "windows-1251" };
  return { content: decode("utf-8", bytes), notUtf8: true };
}

/** Що записати у файл картки, не змінюючи його кодування. */
export function encodeForCard(
  card: Pick<Card, "fileName" | "encoding" | "notUtf8">,
  text: string,
): string | Uint8Array<ArrayBuffer> {
  if (card.notUtf8) throw new NotUtf8Error(card.fileName);
  if (!card.encoding) return text;

  const codes = [...text].map((sign) => windows1251.get(sign));
  const missing = codes.indexOf(undefined);
  if (missing !== -1)
    throw new UnencodableError(card.fileName, [...text][missing]);

  const bytes = Uint8Array.from(codes as number[]);
  // Перевіряємо тим самим читанням, що й наступного разу.
  if (decodeForCard(bytes).content !== text)
    throw new UnencodableError(card.fileName, undefined);
  return bytes;
}

const decode = (encoding: string, bytes: BufferSource): string =>
  new TextDecoder(encoding).decode(bytes);

/** Знак → байт. Кожен із 256 байтів має свій знак, тож зворотний шлях точний. */
const windows1251 = new Map(
  [
    ...decode(
      "windows-1251",
      Uint8Array.from({ length: 256 }, (_, i) => i),
    ),
  ].map((sign, code) => [sign, code]),
);

/**
 * Чи схоже прочитане на український або російський текст. windows-1251 читає
 * БУДЬ-ЯКІ байти, тож KOI8-R, DOS і пошкоджений UTF-8 теж дали б літери: їх
 * видають велика літера після малої, знаки посеред слів і суміш із латинкою.
 */
function looksCyrillic(text: string): boolean {
  const letters = text.match(/[а-яёіїєґ]/gi)?.length ?? 0;
  // eslint-disable-next-line no-control-regex -- це межі ASCII
  const special = text.match(/[^\x00-\x7f]/g)?.length ?? 0;
  return (
    letters > (special * 2) / 3 &&
    // eslint-disable-next-line no-control-regex -- керівні знаки тут і шукаємо
    !/[\x00-\x08\x0e-\x1f\x7f\x98]/.test(text) &&
    !/[а-яёіїєґ][А-ЯЁІЇЄҐ]/.test(text) &&
    !/[a-z][а-яёіїєґ]|[а-яёіїєґ][a-z]/i.test(text)
  );
}

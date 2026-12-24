import { describe, expect, it } from "vitest";
import {
  decodeForCard,
  encodeForCard,
  NotUtf8Error,
  UnencodableError,
} from "./textEncoding";

const all = Uint8Array.from({ length: 256 }, (_, i) => i);
const signs = (encoding: string) => [...new TextDecoder(encoding).decode(all)];
const encode = (encoding: string, text: string) => {
  const table = signs(encoding);
  return Uint8Array.from([...text].map((sign) => table.indexOf(sign)));
};
const file = { fileName: "x.txt", encoding: "windows-1251" as const };
const TEXT = "Привіт, Олено!\r\nЇжак — це «ґаджет» №1, ціна 5 €. Wi-Fi: дім";

describe("читання", () => {
  it("UTF-8 лишається UTF-8", () => {
    expect(decodeForCard(new TextEncoder().encode(TEXT))).toEqual({
      content: TEXT,
    });
  });

  it("windows-1251 показується справжнім текстом", () => {
    expect(decodeForCard(encode("windows-1251", TEXT))).toEqual({
      content: TEXT,
      encoding: "windows-1251",
    });
  });

  it("UTF-16 показується, але лише для читання", () => {
    const utf16 = new Uint8Array(
      new Uint16Array([0xfeff, 0x41f, 0x440]).buffer,
    );
    expect(decodeForCard(utf16)).toEqual({ content: "Пр", notUtf8: true });
  });

  it.each([
    ["KOI8-U", encode("koi8-u", "Привіт, Олено")],
    ["DOS", encode("ibm866", "Привет, мир")],
    ["західне", encode("windows-1252", "café, naïve, Müller")],
    ["пошкоджений UTF-8", new TextEncoder().encode(TEXT).slice(0, -1)],
    ["не текст", all],
  ])("%s за windows-1251 не видається", (_name, bytes) => {
    const text = decodeForCard(bytes);
    expect(text.encoding).toBeUndefined();
    expect(text.notUtf8).toBe(true);
  });
});

describe("запис", () => {
  it("кожен байт windows-1251 вертається собою", () => {
    const table = signs("windows-1251");
    expect(new Set(table).size).toBe(256);
  });

  it("незмінений текст дає ті самі байти, а змінений — те саме кодування", () => {
    const bytes = encode("windows-1251", TEXT);
    expect(encodeForCard(file, TEXT)).toEqual(bytes);
    expect(encodeForCard(file, `${TEXT} ще`)).toEqual(
      encode("windows-1251", `${TEXT} ще`),
    );
  });

  it("чужий знак — відмова з назвою знака", () => {
    expect(() => encodeForCard(file, "Привіт 😀")).toThrow("«😀»");
  });

  it("текст, який наступного разу прочитається інакше, — відмова", () => {
    // Ці два байти — ще й правильний UTF-8.
    expect(() => encodeForCard(file, "Ні")).toThrow(UnencodableError);
  });

  it("файл лише для читання — відмова", () => {
    expect(() =>
      encodeForCard({ fileName: "x.txt", notUtf8: true }, "a"),
    ).toThrow(NotUtf8Error);
  });
});

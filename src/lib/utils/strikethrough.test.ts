import { describe, expect, it } from "vitest";
import {
  lineMarks,
  remapStrikethrough,
  verifyStrikethrough,
} from "./strikethrough";

describe("позначки після правки картки", () => {
  it.each([
    ["рядок додали вище", "a\nb\nc", "new\na\nb\nc", [1], [2]],
    ["рядок прибрали вище", "a\nb\nc", "b\nc", [1], [0]],
    ["рядок додали нижче", "a\nb", "a\nb\nc", [0], [0]],
    ["закреслений рядок змінили", "a\nb\nc", "a\nb!\nc", [1], []],
    ["закреслений рядок прибрали", "a\nb\nc", "a\nc", [1], []],
    ["рядки переставили", "a\nb\nc", "c\na\nb", [2], [0]],
    ["один з однакових прибрали", "a\na\nb", "a\nb", [1], []],
    ["однаковий дописали в кінці", "a\nb\na", "a\nb\na\na", [2], [2]],
    ["однаковий дописали на початку", "a\nb\na", "a\na\nb\na", [2], [3]],
    ["текст стерли", "a\nb", "", [0, 1], []],
    ["CRLF став LF", "a\r\nb\r\nc", "x\na\nb\nc", [1], [2]],
    ["номер поза текстом", "a", "a\nb", [1], []],
  ])("%s", (_name, before, after, marks, expected) => {
    expect(remapStrikethrough(before, after, marks)).toEqual(expected);
  });
});

describe("позначки після зміни файлу іншою програмою", () => {
  const saved = lineMarks("a\nb\nc", [1]);
  it.each([
    ["файл той самий", "a\nb\nc", [1]],
    ["рядок зсунувся", "x\na\nb\nc", [2]],
    ["рядка більше немає", "a\nінший\nc", []],
    ["незрозуміло, котрий із двох", "b\na\nb", []],
  ])("%s", (_name, text, expected) => {
    expect(verifyStrikethrough(text, [1], saved)).toEqual(expected);
  });

  it("старий запис без міток лишає номери, які є в тексті", () => {
    expect(verifyStrikethrough("a\nb", [1, 5])).toEqual([1]);
  });
});

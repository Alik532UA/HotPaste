/**
 * Закреслені рядки зберігаються номерами, а номери після правки тексту вказують
 * на інші рядки. Копіювання пропускає закреслене мовчки, тож правило одне: не
 * певні, що це той самий рядок, — позначка зникає, а текст копіюється.
 */

/** Поле редагування повертає `\n` замість `\r\n`: рядок від цього не інший. */
const linesOf = (text: string): string[] =>
  text.split("\n").map((line) => line.replace(/\r$/, ""));

const positions = <T>(items: T[], wanted: T): number[] =>
  items.flatMap((item, i) => (item === wanted ? [i] : []));

/** Перенести позначки зі старого тексту картки на новий. */
export function remapStrikethrough(
  oldText: string,
  newText: string,
  marks: number[],
): number[] {
  const before = linesOf(oldText);
  const after = linesOf(newText);
  const shortest = Math.min(before.length, after.length);

  let head = 0;
  while (head < shortest && before[head] === after[head]) head++;
  let tail = 0;
  while (
    tail < shortest - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  )
    tail++;

  const moved = marks.flatMap((mark) => {
    if (!(mark in before)) return [];
    const was = positions(before, before[mark]);
    const now = positions(after, before[mark]);
    // Один з однакових рядків прибрали, і котрий саме — невідомо.
    if (now.length < was.length) return [];
    if (now.length === was.length) return [now[was.indexOf(mark)]];
    if (mark < head) return [mark];
    if (mark >= before.length - tail)
      return [mark + after.length - before.length];
    return [];
  });
  return [...new Set(moved)].sort((a, b) => a - b);
}

/** Мітка рядка: сам текст у налаштуваннях не повторюємо. */
function markOf(line: string): string {
  let hash = 0;
  for (let i = 0; i < line.length; i++)
    hash = (Math.imul(hash, 31) + line.charCodeAt(i)) >>> 0;
  return `${line.length}-${hash.toString(16)}`;
}

/** Мітки закреслених рядків — пишуться поруч із номерами. */
export function lineMarks(text: string, marks: number[]): string[] {
  const lines = linesOf(text);
  return marks.map((mark) => markOf(lines[mark] ?? ""));
}

/**
 * Номери з налаштувань, звірені з файлом: його могли змінити іншою програмою.
 * У старих записах міток немає — там лишаються номери, які є в тексті.
 */
export function verifyStrikethrough(
  text: string,
  marks: number[],
  saved?: string[],
): number[] {
  const current = linesOf(text).map(markOf);
  const known = marks.filter((mark) => mark in current);
  if (saved?.length !== marks.length) return known;

  const found = marks.flatMap((mark, i) => {
    if (current[mark] === saved[i]) return [mark];
    const now = positions(current, saved[i]);
    return now.length === 1 ? now : [];
  });
  return [...new Set(found)].sort((a, b) => a - b);
}

/**
 * How well `query` fits `text`: every letter in order, better when they are
 * together, at the start of a word, or in the file name. -1 when it does not.
 */
export function score(query: string, text: string): number {
  if (!query) return 0;
  const lower = text.toLowerCase();
  const name = lower.lastIndexOf("/") + 1;
  const whole = lower.indexOf(query, name);
  if (whole >= 0) return 1000 - (whole - name) - text.length / 100;
  let total = 0;
  let at = -1;
  for (const letter of query) {
    if (letter === " ") continue;
    const next = lower.indexOf(letter, at + 1);
    if (next < 0) return -1;
    if (next === at + 1) total += 8;
    else if (next === 0 || /[^a-z0-9]/.test(lower[next - 1])) total += 6;
    if (next >= name) total += 2;
    at = next;
  }
  return total - text.length / 100;
}

export function best<T>(items: readonly T[], query: string, text: (item: T) => string, limit: number): T[] {
  const wanted = query.trim().toLowerCase();
  if (!wanted) return items.slice(0, limit);
  return items
    .map((item) => ({ item, points: score(wanted, text(item)) }))
    .filter((entry) => entry.points >= 0)
    .sort((a, b) => b.points - a.points)
    .slice(0, limit)
    .map((entry) => entry.item);
}

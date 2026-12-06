// Private to the spec parser. The public `didYouMean` of contracts §5.6 is owned by P2; keep the algorithm in step.

/** Damerau-Levenshtein distance (unrestricted transpositions). */
function distance(a: string, b: string): number {
  const inf = a.length + b.length;
  const last = new Map<string, number>();
  const d: number[][] = [];
  const row = (i: number): number[] => (d[i] ??= []);
  row(0)[0] = inf;
  for (let i = 0; i <= a.length; i++) {
    row(i + 1)[0] = inf;
    row(i + 1)[1] = i;
  }
  for (let j = 0; j <= b.length; j++) {
    row(0)[j + 1] = inf;
    row(1)[j + 1] = j;
  }
  for (let i = 1; i <= a.length; i++) {
    let db = 0;
    for (let j = 1; j <= b.length; j++) {
      const i1 = last.get(b.charAt(j - 1)) ?? 0;
      const j1 = db;
      const cost = a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1;
      if (cost === 0) db = j;
      row(i + 1)[j + 1] = Math.min(
        row(i)[j]! + cost,
        row(i + 1)[j]! + 1,
        row(i)[j + 1]! + 1,
        row(i1)[j1]! + (i - i1 - 1) + 1 + (j - j1 - 1),
      );
    }
    last.set(a.charAt(i - 1), i);
  }
  return row(a.length + 1)[b.length + 1]!;
}

/** Case-insensitive; distance <= max(1, floor(len / 3)); sorted by distance, then candidate. */
export function didYouMean(input: string, candidates: readonly string[], max = 3): string[] {
  const needle = input.toLowerCase();
  const limit = Math.max(1, Math.floor(needle.length / 3));
  return candidates
    .map((c) => ({ c, d: distance(needle, c.toLowerCase()) }))
    .filter((x) => x.d <= limit)
    .sort((x, y) => x.d - y.d || (x.c < y.c ? -1 : x.c > y.c ? 1 : 0))
    .slice(0, max)
    .map((x) => x.c);
}

/** Suggestion text: `did you mean "a", "b"?` */
export function didYouMeanText(matches: readonly string[]): string {
  return `did you mean ${matches.map((m) => JSON.stringify(m)).join(", ")}?`;
}

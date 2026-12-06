// Diagnostic ordering of contracts §5.6, for the diagnostics this module emits. P2 owns the public `sortDiagnostics`.

const unescapeToken = (t: string): string => t.replaceAll("~1", "/").replaceAll("~0", "~");
const isNumeric = (s: string): boolean => /^(?:0|[1-9][0-9]*)$/.test(s);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Segment by segment: both numeric -> numeric order, else UTF-16 order; a prefix sorts first. */
export function comparePointers(a: string, b: string): number {
  const sa = a === "" ? [] : a.split("/").slice(1).map(unescapeToken);
  const sb = b === "" ? [] : b.split("/").slice(1).map(unescapeToken);
  for (let i = 0; i < Math.min(sa.length, sb.length); i++) {
    const x = sa[i]!;
    const y = sb[i]!;
    if (x === y) continue;
    return isNumeric(x) && isNumeric(y) ? Number(x) - Number(y) : cmp(x, y);
  }
  return sa.length - sb.length;
}

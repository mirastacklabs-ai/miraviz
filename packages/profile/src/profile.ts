// contracts §5.4: profile summary (PR2).
import {
  roundSig,
  sanitizeText,
  formatNumber,
  type ProfileData,
  type ProfileKindSummary,
  type SummarySource,
} from "@miraviz/core";
import type { Caps } from "./caps.js";
import { sourceOf } from "./metric.js";

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const round1 = (n: number): number => Number(formatNumber(n, 1));
/** Frame text is sanitized once at the initial cap; the ladder only shortens further. */
const FRAME_CAP = 120;

/** Everything derived from the data, computed once (O(samples)); the caps only decide how much is shown. */
export function profileBuilder(
  d: ProfileData,
  source: SummarySource,
): (caps: Readonly<Caps>) => ProfileKindSummary {
  let total = 0;
  let maxDepth = 0;
  const selfBy = new Map<string, number>();
  for (const s of d.samples) {
    total += s.value;
    if (s.stack.length > maxDepth) maxDepth = s.stack.length;
    const leaf = s.stack[s.stack.length - 1];
    if (leaf === undefined) continue;
    selfBy.set(leaf, (selfBy.get(leaf) ?? 0) + s.value);
  }
  total = roundSig(total, 12);
  // Frames are merged after sanitizing, so the order never depends on raw (hostile) text or input order.
  const merged = new Map<string, number>();
  for (const [f, v] of selfBy) {
    const k = sanitizeText(f, FRAME_CAP);
    merged.set(k, (merged.get(k) ?? 0) + v);
  }
  const top = [...merged.entries()]
    .map(([frame, self]) => ({ frame, self: roundSig(self, 12) }))
    .sort((a, b) => b.self - a.self || cmp(a.frame, b.frame))
    .slice(0, 10);

  return (caps) => {
    const hints = [
      ...new Set(
        d.truncation.hits.map((h) => sanitizeText(`truncated at ${h.limit}=${h.max}`, 120)),
      ),
    ].slice(0, caps.hints);
    return {
      kind: "profile",
      source: sourceOf(source, caps),
      truncated: d.truncation.truncated,
      hints,
      profile: {
        sampleCount: d.samples.length,
        unit: d.unit,
        total,
        maxDepth,
        topSelf: top.slice(0, caps.topSelf).map((t) => ({
          frame: sanitizeText(t.frame, caps.frameChars),
          self: t.self,
          selfPct: total > 0 ? round1((100 * t.self) / total) : 0,
        })),
      },
    };
  };
}

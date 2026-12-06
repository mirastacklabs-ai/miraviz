// contracts §5.4: profile summary (PR2).
import {
  MiravizError,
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

const NOT_FINITE = "profile values are not finite";

/**
 * Everything derived from the data, computed once (O(samples)); the caps only decide how much is shown.
 * Empty-stack samples count in `sampleCount` and `total` but have no leaf, so the `selfPct` of `topSelf` may sum to
 * less than 100. `selfPct` is 0 when `total <= 0`.
 */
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
  if (!Number.isFinite(total)) throw new MiravizError("E_INTERNAL", NOT_FINITE);
  total = roundSig(total, 12);
  // Frames are merged after sanitizing, so the order never depends on raw (hostile) text or input order.
  const merged = new Map<string, number>();
  for (const [f, v] of selfBy) {
    if (!Number.isFinite(v)) throw new MiravizError("E_INTERNAL", NOT_FINITE);
    const k = sanitizeText(f, FRAME_CAP);
    merged.set(k, (merged.get(k) ?? 0) + v);
  }
  const frames = [...merged.entries()].map(([frame, self]) => ({
    frame,
    self: roundSig(self, 12),
  }));
  for (const f of frames)
    if (!Number.isFinite(f.self)) throw new MiravizError("E_INTERNAL", NOT_FINITE);

  return (caps) => {
    // Re-merge on the capped string so a cut never yields duplicate frames, then re-sort.
    const cut = new Map<string, number>();
    for (const f of frames) {
      const k = caps.frameChars >= FRAME_CAP ? f.frame : sanitizeText(f.frame, caps.frameChars);
      cut.set(k, (cut.get(k) ?? 0) + f.self);
    }
    const top = [...cut.entries()]
      .map(([frame, self]) => ({ frame, self: roundSig(self, 12) }))
      .sort((a, b) => b.self - a.self || cmp(a.frame, b.frame))
      .slice(0, caps.topSelf);
    const hints = [
      ...new Set(
        d.truncation.hits.map((h) => sanitizeText(`truncated at ${h.limit}=${h.max}`, 120)),
      ),
    ]
      .sort(cmp)
      .slice(0, caps.hints);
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
        topSelf: top.map((t) => ({
          frame: t.frame,
          self: t.self,
          selfPct: total > 0 ? round1((100 * t.self) / total) : 0,
        })),
      },
    };
  };
}

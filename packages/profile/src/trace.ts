// contracts §5.4: trace summary (TR2). D-78 order independence, D-79 conventions (sanitize then merge, re-merge after
// every cut, sorted hints, roundSig(·,12), non-finite -> E_INTERNAL).
import {
  MiravizError,
  roundSig,
  sanitizeText,
  truncationNotice,
  type SummarySource,
  type TraceData,
  type TraceSummary,
} from "@miraviz/core";
import type { Caps } from "./caps.js";
import { sourceOf } from "./metric.js";

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const NAME_CAP = 64;
const MAX_MS = 8.64e15; // Date's range
const NOT_FINITE = "trace durations are not finite";
const UNKNOWN = "(unknown)";

const iso = (ms: bigint): string => {
  const n = Number(ms);
  if (!Number.isFinite(n) || Math.abs(n) > MAX_MS) {
    throw new MiravizError("E_PARSE", "timestamp is outside the supported range");
  }
  return new Date(n).toISOString();
};
const NS_PER_MS = 1_000_000n;
const floorMs = (ns: bigint): bigint =>
  ns >= 0n ? ns / NS_PER_MS : -((-ns + NS_PER_MS - 1n) / NS_PER_MS);
// BigInt division truncates toward zero, which already is the ceiling for a negative value.
const ceilMs = (ns: bigint): bigint =>
  ns >= 0n ? (ns + NS_PER_MS - 1n) / NS_PER_MS : -(-ns / NS_PER_MS);

/** Stats are computed once (O(spans log spans)); the caps only decide how much is shown. */
export function traceBuilder(
  d: TraceData,
  source: SummarySource,
): (caps: Readonly<Caps>) => TraceSummary {
  // Per-trace window; an end before its start is clamped to zero duration (D-25).
  const windows = new Map<string, { start: bigint; end: bigint }>();
  const rawServices = new Map<string, number>();
  // traceId -> spanId -> smallest parentId ("" = none), order independent (nested: no composite-key collisions)
  const parentOf = new Map<string, Map<string, string>>();
  for (const s of d.spans) {
    const end = s.endNs < s.startNs ? s.startNs : s.endNs;
    const w = windows.get(s.traceId);
    if (w === undefined) windows.set(s.traceId, { start: s.startNs, end });
    else {
      if (s.startNs < w.start) w.start = s.startNs;
      if (end > w.end) w.end = end;
    }
    rawServices.set(s.service, (rawServices.get(s.service) ?? 0) + 1);
    let spans = parentOf.get(s.traceId);
    if (spans === undefined) parentOf.set(s.traceId, (spans = new Map()));
    const p = s.parentId ?? "";
    const prev = spans.get(s.spanId);
    if (prev === undefined || p < prev) spans.set(s.spanId, p);
  }

  let minMs = 0;
  let maxMs = 0;
  let first = true;
  let start = 0n;
  let end = 0n;
  for (const w of windows.values()) {
    const ms = Number(w.end - w.start) / 1e6;
    if (!Number.isFinite(ms)) throw new MiravizError("E_INTERNAL", NOT_FINITE);
    const r = roundSig(ms, 12);
    if (first) {
      minMs = maxMs = r;
      start = w.start;
      end = w.end;
      first = false;
    } else {
      if (r < minMs) minMs = r;
      if (r > maxMs) maxMs = r;
      if (w.start < start) start = w.start;
      if (w.end > end) end = w.end;
    }
  }

  // Depth: root = 1; a span whose parent is absent from its trace is a root; a cycle is entered at the first key in
  // sorted order and that span counts as a root. Sorted iteration keeps the result independent of input order.
  let maxDepth = 0;
  for (const spans of parentOf.values()) {
    const depth = new Map<string, number>();
    for (const k of [...spans.keys()].sort(cmp)) {
      if (depth.has(k)) continue;
      const path: string[] = [];
      const onPath = new Set<string>();
      const assign = (seg: string[], from: number): void => {
        let n = from;
        for (let i = seg.length - 1; i >= 0; i--) depth.set(seg[i] as string, ++n);
      };
      let cur = k;
      for (;;) {
        const known = depth.get(cur);
        if (known !== undefined) {
          assign(path, known);
          break;
        }
        if (onPath.has(cur)) {
          // Cycle: the repeated span becomes a root; its in-cycle ancestors hang below it, as do its descendants.
          const j = path.indexOf(cur);
          depth.set(cur, 1);
          assign(path.slice(j + 1), 1);
          assign(path.slice(0, j), 1);
          break;
        }
        path.push(cur);
        onPath.add(cur);
        const p = spans.get(cur) as string;
        if (p === "" || !spans.has(p)) {
          assign(path, 0);
          break;
        }
        cur = p;
      }
    }
    for (const v of depth.values()) if (v > maxDepth) maxDepth = v;
  }

  // Services are merged after sanitizing at the initial cap.
  const merged = new Map<string, number>();
  for (const [name, n] of rawServices) {
    const k = sanitizeText(name === "" ? UNKNOWN : name, NAME_CAP);
    merged.set(k, (merged.get(k) ?? 0) + n);
  }
  const services = [...merged.entries()].map(([name, spans]) => ({ name, spans }));

  const timeStart = windows.size === 0 ? "1970-01-01T00:00:00.000Z" : iso(floorMs(start));
  const timeEnd = windows.size === 0 ? "1970-01-01T00:00:00.000Z" : iso(ceilMs(end));

  return (caps) => {
    // Re-merge on the capped string so a cut never yields duplicate names, then re-sort.
    const cut = new Map<string, number>();
    for (const s of services) {
      const k = caps.labelName >= NAME_CAP ? s.name : sanitizeText(s.name, caps.labelName);
      cut.set(k, (cut.get(k) ?? 0) + s.spans);
    }
    const all = [...cut.entries()]
      .map(([name, spans]) => ({ name, spans }))
      .sort((a, b) => b.spans - a.spans || cmp(a.name, b.name));
    const hints = [
      ...new Set(
        d.truncation.hits.map((h) =>
          h.limit === "spansWithoutTimestamp"
            ? truncationNotice(h)
            : sanitizeText(`truncated at ${h.limit}=${h.max}`, 120),
        ),
      ),
    ]
      .sort(cmp)
      .slice(0, caps.hints);
    const omitted = Math.max(0, all.length - caps.services);
    return {
      kind: "trace",
      source: sourceOf(source, caps),
      truncated: d.truncation.truncated,
      hints,
      trace: {
        traceCount: windows.size,
        spanCount: d.spans.length,
        services: all.slice(0, caps.services),
        ...(omitted > 0 ? { servicesOmitted: omitted } : {}),
        maxDepth,
        durationMs: { min: minMs, max: maxMs },
        time: { start: timeStart, end: timeEnd },
      },
    };
  };
}

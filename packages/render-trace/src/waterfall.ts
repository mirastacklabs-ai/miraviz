// contracts §5.7 / §6: WaterfallData for one trace (the longest in the data, ties: smallest traceId).
import { cutText } from "@miraviz/core";
import type { AttrValue, Span, TraceData, WaterfallData, WaterfallSpan } from "@miraviz/core";
import { MAX_TEXT, buildTree, cut, endOf, groupTraces, isoMs, type TraceInfo } from "./model.js";

const MAX_ATTRS = 32;
/** Attributes the adapters derive from the OTLP scope and span kind (D-114): outside the cap, listed after the rest. */
const DERIVED_ATTRS = new Set(["otel.scope.name", "otel.scope.version", "span.kind"]);
const MAX_ATTR_VALUE = 256;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Nanoseconds → microseconds with 3 decimals (exact: the input is an integer). */
function us3(ns: bigint): number {
  return Number((Number(ns) / 1000).toFixed(3));
}

function attrString(v: AttrValue): string {
  return cutText(String(v), MAX_ATTR_VALUE);
}

function empty(traceCount: number): WaterfallData {
  return {
    traceId: "",
    start: isoMs(0),
    durationUs: 0,
    traceCount,
    services: [],
    spans: [],
  };
}

function criticalPath(root: Span, children: Map<string, Span[]>): Set<string> {
  const out = new Set<string>();
  let cur: Span | undefined = root;
  while (cur !== undefined && !out.has(cur.spanId)) {
    out.add(cur.spanId);
    let best: Span | undefined;
    for (const c of children.get(cur.spanId) ?? []) {
      if (out.has(c.spanId)) continue;
      if (
        best === undefined ||
        endOf(c) > endOf(best) ||
        (endOf(c) === endOf(best) && c.spanId < best.spanId)
      ) {
        best = c;
      }
    }
    cur = best;
  }
  return out;
}

export function buildWaterfall(d: TraceData): WaterfallData {
  const traces = groupTraces(d);
  if (traces.length === 0) return empty(0);
  let pick = traces[0] as TraceInfo; // traces are sorted by traceId, so strict `>` keeps the smallest id on ties
  for (const t of traces) {
    if (t.endNs - t.startNs > pick.endNs - pick.startNs) pick = t;
  }
  const { roots, children } = buildTree(pick);
  const critical = criticalPath(roots[0] as Span, children);
  const services = [...new Set(pick.spans.map((s) => s.service))].sort(cmp);
  const serviceIdx = new Map(services.map((s, i) => [s, i]));

  const spans: WaterfallSpan[] = [];
  // Iterative pre-order DFS: children are pushed in reverse so they pop in order.
  const stack: Array<{ s: Span; parent: number; depth: number }> = [];
  for (let i = roots.length - 1; i >= 0; i--)
    stack.push({ s: roots[i] as Span, parent: -1, depth: 0 });
  const visited = new Set<string>();
  while (stack.length > 0) {
    const { s, parent, depth } = stack.pop() as { s: Span; parent: number; depth: number };
    if (visited.has(s.spanId)) continue;
    visited.add(s.spanId);
    const idx = spans.length;
    const keys = Object.keys(s.attrs).sort(cmp);
    const attrs: Array<[string, string]> = [
      ...keys.filter((k) => !DERIVED_ATTRS.has(k)).slice(0, MAX_ATTRS),
      ...keys.filter((k) => DERIVED_ATTRS.has(k)),
    ].map((k) => [cut(k, MAX_TEXT), attrString(s.attrs[k] as AttrValue)]);
    spans.push({
      id: s.spanId,
      parent,
      depth,
      name: cut(s.name, MAX_TEXT),
      service: serviceIdx.get(s.service) as number,
      startUs: us3(s.startNs - pick.startNs),
      durationUs: us3(endOf(s) - s.startNs),
      // `ok` is shown as `unset`: legacy Jaeger JSON cannot express OTLP OK, and the view only distinguishes errors (D-114).
      status: s.status === "ok" ? "unset" : s.status,
      critical: critical.has(s.spanId),
      attrs,
    });
    const kids = children.get(s.spanId) ?? [];
    for (let i = kids.length - 1; i >= 0; i--)
      stack.push({ s: kids[i] as Span, parent: idx, depth: depth + 1 });
  }
  return {
    traceId: pick.traceId,
    start: isoMs(Number(pick.startNs / 1_000_000n)),
    durationUs: us3(pick.endNs - pick.startNs),
    traceCount: traces.length,
    services,
    spans,
  };
}

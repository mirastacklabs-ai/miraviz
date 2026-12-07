// Shared trace analysis for the waterfall and the trace list (contracts §5.7). Pure and deterministic.
import type { Span, TraceData } from "@miraviz/core";

export interface TraceInfo {
  traceId: string;
  spans: Span[]; // unique spanIds (D-66: duplicates resolved by a total order), sorted by that order
  startNs: bigint;
  endNs: bigint;
}

/** Span end clamped to its start (clock skew, D-25: a negative duration is a zero duration). */
export function endOf(s: Span): bigint {
  return s.endNs < s.startNs ? s.startNs : s.endNs;
}

/** Text cap for span names, service names, attribute keys and span/trace ids (D-67, D-152), in UTF-16 units. */
export const MAX_TEXT = 256;

/** Cuts to at most `max` UTF-16 units without splitting a surrogate pair. */
export function cut(s: string, max: number): string {
  if (s.length <= max) return s;
  let end = max;
  const c = s.charCodeAt(end - 1);
  if (c >= 0xd800 && c <= 0xdbff) end -= 1;
  return s.slice(0, end);
}

/** Epoch ms → ISO string; non-finite or out-of-range values fall back to the epoch. */
export function isoMs(ms: number): string {
  return Number.isFinite(ms) && Math.abs(ms) <= 8.64e15
    ? new Date(ms).toISOString()
    : new Date(0).toISOString();
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const cmpBig = (a: bigint, b: bigint): number => (a < b ? -1 : a > b ? 1 : 0);

/** Earliest start, then smallest spanId. */
export function bySpanStart(a: Span, b: Span): number {
  return cmpBig(a.startNs, b.startNs) || cmp(a.spanId, b.spanId);
}

const attrsKey = (a: Span["attrs"]): string =>
  JSON.stringify(
    Object.keys(a)
      .sort(cmp)
      .map((k) => [k, a[k]]),
  );

/** Total order over spans: independent of input order, so duplicate spanIds resolve deterministically. */
function totalOrder(a: Span, b: Span): number {
  return (
    cmp(a.traceId, b.traceId) ||
    cmp(a.spanId, b.spanId) ||
    cmpBig(a.startNs, b.startNs) ||
    cmpBig(a.endNs, b.endNs) ||
    cmp(a.name, b.name) ||
    cmp(a.service, b.service) ||
    cmp(attrsKey(a.attrs), attrsKey(b.attrs))
  );
}

/** Groups spans by trace id (output sorted by traceId). Ids are capped at 256 units (D-67). */
export function groupTraces(d: TraceData): TraceInfo[] {
  const capped = d.spans.map((s): Span => {
    const traceId = cut(s.traceId, MAX_TEXT);
    const spanId = cut(s.spanId, MAX_TEXT);
    const parentId = s.parentId === undefined ? undefined : cut(s.parentId, MAX_TEXT);
    // C2-Q06: service and name are cut too, so root names/services and legend labels are bounded everywhere.
    const service = cut(s.service, MAX_TEXT);
    const name = cut(s.name, MAX_TEXT);
    if (
      traceId === s.traceId &&
      spanId === s.spanId &&
      parentId === s.parentId &&
      service === s.service &&
      name === s.name
    ) {
      return s;
    }
    return {
      ...s,
      traceId,
      spanId,
      service,
      name,
      ...(parentId !== undefined ? { parentId } : {}),
    };
  });
  capped.sort(totalOrder);
  const by = new Map<string, TraceInfo>();
  let prev: Span | undefined;
  for (const s of capped) {
    if (prev !== undefined && prev.traceId === s.traceId && prev.spanId === s.spanId) continue;
    prev = s;
    const end = endOf(s);
    const t = by.get(s.traceId);
    if (t === undefined)
      by.set(s.traceId, { traceId: s.traceId, spans: [s], startNs: s.startNs, endNs: end });
    else {
      t.spans.push(s);
      if (s.startNs < t.startNs) t.startNs = s.startNs;
      if (end > t.endNs) t.endNs = end;
    }
  }
  return [...by.values()].sort((a, b) => cmp(a.traceId, b.traceId));
}

export interface TraceTree {
  /** Root spans: the primary root first (earliest start, then spanId), then orphans and cycle members. */
  roots: Span[];
  children: Map<string, Span[]>; // by startNs then spanId
}

/** Root = a span whose parentId is absent or not in the trace. Spans only reachable through a parent cycle
 *  become additional roots (earliest first) so that no span is dropped. */
export function buildTree(t: TraceInfo): TraceTree {
  const ids = new Set(t.spans.map((s) => s.spanId));
  const children = new Map<string, Span[]>();
  const roots: Span[] = [];
  for (const s of t.spans) {
    if (s.parentId === undefined || !ids.has(s.parentId)) roots.push(s);
    else {
      const list = children.get(s.parentId);
      if (list === undefined) children.set(s.parentId, [s]);
      else list.push(s);
    }
  }
  roots.sort(bySpanStart);
  for (const list of children.values()) list.sort(bySpanStart);
  // Cycle members: reached from no root. Mark everything reachable, then promote the earliest leftover.
  const reached = new Set<string>();
  const mark = (r: Span): void => {
    const stack = [r];
    while (stack.length > 0) {
      const s = stack.pop() as Span;
      if (reached.has(s.spanId)) continue;
      reached.add(s.spanId);
      for (const c of children.get(s.spanId) ?? []) stack.push(c);
    }
  };
  for (const r of roots) mark(r);
  for (const s of [...t.spans].sort(bySpanStart)) {
    if (!reached.has(s.spanId)) {
      roots.push(s);
      mark(s);
    }
  }
  return { roots, children };
}

/** The primary root of a trace. */
export function rootOf(t: TraceInfo): Span {
  return buildTree(t).roots[0] as Span;
}

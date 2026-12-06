// Shared trace analysis for the waterfall and the trace list (contracts §5.7). Pure and deterministic.
import type { Span, TraceData } from "@miraviz/core";

export interface TraceInfo {
  traceId: string;
  spans: Span[]; // unique spanIds, first occurrence wins, input order
  startNs: bigint;
  endNs: bigint;
}

/** Span end clamped to its start (clock skew, D-25: a negative duration is a zero duration). */
export function endOf(s: Span): bigint {
  return s.endNs < s.startNs ? s.startNs : s.endNs;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const cmpBig = (a: bigint, b: bigint): number => (a < b ? -1 : a > b ? 1 : 0);

/** Earliest start, then smallest spanId. */
export function bySpanStart(a: Span, b: Span): number {
  return cmpBig(a.startNs, b.startNs) || cmp(a.spanId, b.spanId);
}

/** Groups spans by trace id (output sorted by traceId). */
export function groupTraces(d: TraceData): TraceInfo[] {
  const by = new Map<string, TraceInfo>();
  const seen = new Set<string>();
  for (const s of d.spans) {
    const key = `${s.traceId}\u0000${s.spanId}`;
    if (seen.has(key)) continue;
    seen.add(key);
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

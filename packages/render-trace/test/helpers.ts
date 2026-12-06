import type { Span, SpanStatus, TraceData } from "@miraviz/core";

export const HOSTILE = "<img src=x onerror=alert(1)></script>&amp; \"'";
const T0 = 1_700_000_000_000_000_000n; // epoch ns

export interface S {
  id: string;
  parent?: string;
  name?: string;
  svc?: string;
  startUs: number;
  durUs: number;
  status?: SpanStatus;
  trace?: string;
  attrs?: Record<string, string | number | boolean>;
}

export function span(s: S): Span {
  const start = T0 + BigInt(Math.round(s.startUs * 1000));
  return {
    traceId: s.trace ?? "aaaa",
    spanId: s.id,
    ...(s.parent !== undefined ? { parentId: s.parent } : {}),
    name: s.name ?? `op-${s.id}`,
    service: s.svc ?? "web",
    startNs: start,
    endNs: start + BigInt(Math.round(s.durUs * 1000)),
    status: s.status ?? "ok",
    attrs: s.attrs ?? {},
  };
}

export function trace(spans: Span[]): TraceData {
  return { kind: "trace", spans, truncation: { truncated: false, hits: [] } };
}

/** A small checkout trace: web -> api -> (db, cache), plus a sibling task. */
export function smallTrace(): TraceData {
  return trace([
    span({ id: "01", name: "GET /checkout", svc: "web", startUs: 0, durUs: 12000 }),
    span({ id: "02", parent: "01", name: "POST /pay", svc: "api", startUs: 500, durUs: 9000 }),
    span({
      id: "03",
      parent: "02",
      name: "SELECT orders",
      svc: "db",
      startUs: 1000,
      durUs: 3000,
      attrs: { "db.system": "postgres", rows: 12 },
    }),
    span({
      id: "04",
      parent: "02",
      name: "cache.get",
      svc: "cache",
      startUs: 4500,
      durUs: 400,
      status: "error",
    }),
    span({ id: "05", parent: "01", name: "render", svc: "web", startUs: 9800, durUs: 2000 }),
  ]);
}

/** Large single trace: n spans in a tree of fan-out 4. */
export function bigTrace(n: number): TraceData {
  const spans: Span[] = [];
  for (let i = 0; i < n; i++) {
    const parent = i === 0 ? undefined : Math.floor((i - 1) / 4);
    spans.push(
      span({
        id: i.toString(16).padStart(8, "0"),
        ...(parent !== undefined ? { parent: parent.toString(16).padStart(8, "0") } : {}),
        name: `operation-number-${i}`,
        svc: `svc-${i % 7}`,
        startUs: i * 10,
        durUs: 5000 - (i % 50) * 10,
        attrs: { idx: i, kind: "x".repeat(20), region: "eu" },
      }),
    );
  }
  return trace(spans);
}

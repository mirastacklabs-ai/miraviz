import { isFetchError, type FetchError, type FetchLimits, type ResolvedRange } from "@miraviz/core";
import type { Connector, QueryObject } from "@miraviz/core";
import { connectorHarness, type ConnectorHarness, type Interaction } from "./harness/index.js";
import { URL_BASE, sig } from "./helpers.js";

export const range: ResolvedRange = {
  fromMs: 1_700_000_000_000,
  toMs: 1_700_003_600_000,
  stepMs: 60_000,
};
export const TID = "0af7651916cd43dd8448eb211c80319c";
export const SID1 = "b7ad6b7169203331";
export const SID2 = "00f067aa0ba902b7";

export function h(
  type: string,
  interactions: Interaction[],
  d: Record<string, unknown> = {},
  env: Record<string, string> = {},
): ConnectorHarness {
  return connectorHarness({
    def: { type, url: URL_BASE, ...d } as never,
    fixture: { interactions },
    env,
  });
}

export function run(
  connector: Connector,
  x: ConnectorHarness,
  query: QueryObject,
  over: { limits?: Partial<FetchLimits>; range?: ResolvedRange | null } = {},
) {
  return connector.fetch({
    source: x.source,
    http: x.http,
    query,
    range: over.range === undefined ? range : over.range,
    limits: { ...x.source.limits, ...over.limits },
    signal: sig(),
  });
}

export async function fails(p: Promise<unknown>): Promise<FetchError> {
  try {
    await p;
  } catch (e) {
    if (isFetchError(e)) return e;
    throw e;
  }
  throw new Error("expected FetchError");
}

export const get = (
  path: string,
  response: Interaction["response"],
  query?: Record<string, string>,
): Interaction => ({
  request: { method: "GET", path, ...(query ? { query } : {}) },
  response,
});

/** The same two-span trace as Jaeger api_v3 OTLP JSON and as the legacy API (µs). */
export const otlpTrace = (traceId = TID): unknown => ({
  resourceSpans: [
    {
      resource: { attributes: [{ key: "service.name", value: { stringValue: "web" } }] },
      scopeSpans: [
        {
          spans: [
            {
              traceId,
              spanId: SID1,
              name: "GET /",
              startTimeUnixNano: "1700000000000000000",
              endTimeUnixNano: "1700000000050000000",
              status: { code: 2 },
              attributes: [{ key: "http.method", value: { stringValue: "GET" } }],
            },
          ],
        },
      ],
    },
    {
      resource: { attributes: [{ key: "service.name", value: { stringValue: "db" } }] },
      scopeSpans: [
        {
          spans: [
            {
              traceId,
              spanId: SID2,
              parentSpanId: SID1,
              name: "SELECT",
              startTimeUnixNano: "1700000000010000000",
              endTimeUnixNano: "1700000000030000000",
              attributes: [{ key: "db.rows", value: { intValue: "3" } }],
            },
          ],
        },
      ],
    },
  ],
});
export const legacyTrace = (traceId = TID): unknown => ({
  traceID: traceId,
  spans: [
    {
      traceID: traceId,
      spanID: SID1,
      operationName: "GET /",
      references: [],
      startTime: 1_700_000_000_000_000,
      duration: 50_000,
      tags: [
        { key: "http.method", type: "string", value: "GET" },
        { key: "error", type: "bool", value: true },
      ],
      processID: "p1",
    },
    {
      traceID: traceId,
      spanID: SID2,
      operationName: "SELECT",
      references: [{ refType: "CHILD_OF", traceID: traceId, spanID: SID1 }],
      startTime: 1_700_000_000_010_000,
      duration: 20_000,
      tags: [{ key: "db.rows", type: "int64", value: 3 }],
      processID: "p2",
    },
  ],
  processes: { p1: { serviceName: "web" }, p2: { serviceName: "db" } },
});

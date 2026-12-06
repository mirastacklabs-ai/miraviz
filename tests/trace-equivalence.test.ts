// TR5 / M5 (D-114): one trace as Jaeger /api/v3 OTLP JSON and as legacy Jaeger JSON (VictoriaTraces, Jaeger <= 2.15)
// gives the same model and byte-identical HTML and SVG. Payload shapes follow what the real stacks returned: legacy spans
// carry `span.kind` / `otel.scope.name` as string tags and `error` as a string tag; OTLP carries them as fields.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { FILE_LIMITS, MAX_FILE_BYTES, type TraceData } from "../packages/core/src/index.js";
import { jaeger } from "../packages/adapters/src/formats/jaeger.js";
import { otlpTraces } from "../packages/adapters/src/formats/otlp-traces.js";
import { run } from "../packages/cli/src/index.js";

const TID = "0123456789abcdef0123456789abcdef";
interface S {
  id: string;
  parent?: string;
  name: string;
  service: string;
  startUs: number;
  durUs: number;
  kind: "server" | "client" | "internal";
  error?: boolean;
  /** OTLP STATUS_CODE_OK: legacy Jaeger JSON has no way to say it. */
  otlpOk?: boolean;
  depth: number;
}
const SPANS: S[] = [
  {
    id: "00000000000000a1",
    name: "GET /checkout",
    service: "svc-00",
    startUs: 1_700_000_000_000_000,
    durUs: 900_000,
    kind: "server",
    depth: 0,
  },
  {
    id: "00000000000000a2",
    parent: "00000000000000a1",
    name: "db.query",
    service: "svc-01",
    startUs: 1_700_000_000_100_000,
    durUs: 300_000,
    kind: "client",
    depth: 1,
  },
  {
    id: "00000000000000a3",
    parent: "00000000000000a1",
    name: "render",
    service: "svc-02",
    startUs: 1_700_000_000_450_000,
    durUs: 200_000,
    kind: "internal",
    error: true,
    depth: 1,
  },
  {
    id: "00000000000000a4",
    parent: "00000000000000a2",
    name: "cache.get",
    service: "svc-01",
    startUs: 1_700_000_000_150_000,
    durUs: 50_000,
    kind: "internal",
    depth: 2,
  },
];
const KIND = { internal: 1, server: 2, client: 3 } as const;

function otlp(spans: S[]): string {
  const byService = new Map<string, unknown[]>();
  for (const s of spans) {
    const list = byService.get(s.service) ?? [];
    list.push({
      traceId: TID,
      spanId: s.id,
      ...(s.parent ? { parentSpanId: s.parent } : {}),
      name: s.name,
      kind: KIND[s.kind],
      startTimeUnixNano: String(BigInt(s.startUs) * 1000n),
      endTimeUnixNano: String(BigInt(s.startUs + s.durUs) * 1000n),
      attributes: [{ key: "it.depth", value: { intValue: String(s.depth) } }],
      status: s.error ? { code: 2, message: "synthetic error" } : { code: s.otlpOk ? 1 : 0 },
    });
    byService.set(s.service, list);
  }
  // Jaeger /api/v3: one {"result": {...}} document per line.
  return `${JSON.stringify({
    result: {
      resourceSpans: [...byService].map(([service, list]) => ({
        resource: { attributes: [{ key: "service.name", value: { stringValue: service } }] },
        scopeSpans: [{ scope: { name: "miraviz-it" }, spans: list }],
      })),
    },
  })}\n`;
}

function legacy(spans: S[]): string {
  const services = [...new Set(spans.map((s) => s.service))];
  const processes: Record<string, unknown> = {};
  services.forEach((s, i) => (processes[`p${i + 1}`] = { serviceName: s, tags: [] }));
  return JSON.stringify({
    data: [
      {
        traceID: TID,
        processes,
        spans: spans.map((s) => ({
          traceID: TID,
          spanID: s.id,
          operationName: s.name,
          references: s.parent ? [{ refType: "CHILD_OF", traceID: TID, spanID: s.parent }] : [],
          startTime: s.startUs,
          duration: s.durUs,
          processID: `p${services.indexOf(s.service) + 1}`,
          logs: [],
          warnings: null,
          flags: 1,
          tags: [
            { key: "otel.scope.name", type: "string", value: "miraviz-it" },
            { key: "it.depth", type: "int64", value: s.depth },
            { key: "span.kind", type: "string", value: s.kind },
            { key: "error", type: "string", value: s.error ? "true" : "false" },
          ],
        })),
      },
    ],
  });
}

const parseWith = async (a: typeof jaeger, text: string): Promise<TraceData> => {
  const r = await a.parse(
    (async function* () {
      yield new TextEncoder().encode(text);
    })(),
    { limits: FILE_LIMITS, maxBytes: MAX_FILE_BYTES },
  );
  if (r.dataset.kind !== "trace") throw new Error("kind");
  return r.dataset;
};
const sorted = (d: TraceData) => [...d.spans].sort((a, b) => (a.spanId < b.spanId ? -1 : 1));

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

async function render(text: string): Promise<{ html: string; svg: string }> {
  const dir = mkdtempSync(join(tmpdir(), "miraviz-eq-"));
  dirs.push(dir);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "trace.json"), text);
  writeFileSync(
    join(dir, "s.miraviz.json"),
    JSON.stringify({
      version: "1",
      title: "Same trace",
      ask: "Is it the same?",
      data: { t: { file: "trace.json" } },
      panels: [
        {
          id: "p",
          title: "p",
          rationale: "r",
          data: "t",
          intent: "trace-waterfall",
          chart: "waterfall",
        },
        { id: "l", title: "l", rationale: "r", data: "t", intent: "trace-list", chart: "table" },
      ],
    }),
  );
  let err = "";
  const code = await run(
    ["render", "s.miraviz.json", "--html", "--svg", "--out", "out", "--json"],
    { out: () => undefined, err: (s) => (err += s) },
    { cwd: dir },
  );
  expect(code, err).toBe(0);
  return {
    html: readFileSync(join(dir, "out/s.html"), "utf8"),
    svg: readFileSync(join(dir, "out/s.svg"), "utf8"),
  };
}

describe("legacy Jaeger JSON and OTLP JSON of one trace (D-114)", () => {
  it("parse to deep-equal models (kind and scope are attributes in both; no duplicates)", async () => {
    const a = await parseWith(otlpTraces, otlp(SPANS));
    const b = await parseWith(jaeger, legacy(SPANS));
    expect(a.spans).toHaveLength(SPANS.length);
    expect(sorted(a)).toEqual(sorted(b));
    const root = sorted(a).find((s) => s.spanId === "00000000000000a1");
    expect(root?.attrs).toEqual({
      "it.depth": 0,
      "otel.scope.name": "miraviz-it",
      "span.kind": "server",
    });
    expect(
      sorted(a)
        .filter((s) => s.status === "error")
        .map((s) => s.spanId),
    ).toEqual(["00000000000000a3"]);
  });

  it("render to byte-identical HTML and SVG", async () => {
    const a = await render(otlp(SPANS));
    const b = await render(legacy(SPANS));
    expect(a.svg).toContain("GET /checkout");
    expect(a.html.length).toBeGreaterThan(10_000);
    expect(a.svg === b.svg).toBe(true);
    expect(a.html === b.html).toBe(true);
  });

  it("an OTLP OK status (inexpressible in legacy JSON) renders the same as an unset one", async () => {
    const ok = SPANS.map((s) => ({ ...s, otlpOk: !s.error }));
    const a = await parseWith(otlpTraces, otlp(ok));
    expect(a.spans.filter((s) => s.status === "ok")).toHaveLength(3); // the model keeps it (§5.1.2)
    const ra = await render(otlp(ok));
    const rb = await render(legacy(SPANS));
    expect(ra.svg === rb.svg).toBe(true);
    expect(ra.html === rb.html).toBe(true);
  });

  it("legacy otel.status_code tags are the span status, not attributes", async () => {
    const text = JSON.stringify({
      data: [
        {
          traceID: TID,
          processes: { p1: { serviceName: "s" } },
          spans: [
            {
              traceID: TID,
              spanID: "00000000000000b1",
              operationName: "x",
              references: [],
              startTime: 1,
              duration: 2,
              processID: "p1",
              tags: [
                { key: "otel.status_code", type: "string", value: "ERROR" },
                { key: "otel.status_description", type: "string", value: "boom" },
              ],
            },
            {
              traceID: TID,
              spanID: "00000000000000b2",
              operationName: "y",
              references: [],
              startTime: 1,
              duration: 2,
              processID: "p1",
              tags: [{ key: "otel.status_code", type: "string", value: "OK" }],
            },
          ],
        },
      ],
    });
    const d = await parseWith(jaeger, text);
    expect(d.spans.map((s) => [s.status, s.attrs])).toEqual([
      ["error", {}],
      ["ok", {}],
    ]);
  });

  it("an explicit span attribute named span.kind wins over the OTLP kind field", async () => {
    const doc = JSON.parse(otlp(SPANS)) as {
      result: {
        resourceSpans: Array<{ scopeSpans: Array<{ spans: Array<Record<string, unknown>> }> }>;
      };
    };
    const first = doc.result.resourceSpans[0]?.scopeSpans[0]?.spans[0] as Record<string, unknown>;
    (first["attributes"] as unknown[]).push({ key: "span.kind", value: { stringValue: "custom" } });
    const d = await parseWith(otlpTraces, JSON.stringify(doc));
    expect(d.spans.find((s) => s.spanId === first["spanId"])?.attrs["span.kind"]).toBe("custom");
  });
});

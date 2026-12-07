import { protoReader, protoWrite } from "@miraviz/core";
import { describe, expect, it } from "vitest";
import { pyroscopeConnector } from "../src/pyroscope.js";
import { CONNECTORS } from "../src/index.js";
import type { Interaction } from "./harness/index.js";
import { CPU_DATASET, b64, cpuPprof, gz, recording } from "./pprof-helpers.js";
import { fails, h, range, run } from "./trace-helpers.js";
import { sig } from "./helpers.js";

const SELECT = "/querier.v1.QuerierService/SelectMergeProfile";
const TYPES = "/querier.v1.QuerierService/ProfileTypes";
const QUERY = 'process_cpu:cpu:nanoseconds:cpu:nanoseconds{service_name="web"}';
const TYPE = "process_cpu:cpu:nanoseconds:cpu:nanoseconds";
const text = (b: Uint8Array): string => new TextDecoder().decode(b);

function reqBytes(type: string, selector: string, r = range): Uint8Array {
  return protoWrite([
    { field: 1, value: type },
    { field: 2, value: selector },
    { field: 3, value: BigInt(r.fromMs) },
    { field: 4, value: BigInt(r.toMs) },
  ]);
}
const select = (
  response: Interaction["response"],
  type = TYPE,
  selector = '{service_name="web"}',
): Interaction => ({
  request: {
    method: "POST",
    path: SELECT,
    body: text(reqBytes(type, selector)),
    headers: { "content-type": "application/proto" },
  },
  response,
});
const ok = {
  status: 200,
  headers: { "content-type": "application/proto" },
  bodyBase64: b64(cpuPprof()),
};

describe("pyroscope fetch", () => {
  it("is registered and not timeless", () => {
    expect(CONNECTORS.pyroscope).toBe(pyroscopeConnector);
    expect(pyroscopeConnector.timeless).toBe(false);
    expect(pyroscopeConnector.type).toBe("pyroscope");
  });

  it("POSTs a Connect proto request with type, selector and start/end ms, and parses the raw pprof", async () => {
    const x = h("pyroscope", [select(ok)]);
    const rec = recording(x.http);
    const r = await pyroscopeConnector.fetch({
      source: x.source,
      http: rec.http,
      query: { query: QUERY },
      range,
      limits: x.source.limits,
      signal: sig(),
    });
    x.fake.assertDone();
    expect(r.format).toBe("pprof");
    expect(r.dataset).toEqual(CPU_DATASET);
    expect(r.truncation).toEqual({ truncated: false, hits: [] });
    const [req] = rec.requests;
    expect(req?.method).toBe("POST");
    expect(req?.path).toEqual(["querier.v1.QuerierService", "SelectMergeProfile"]);
    expect(req?.params).toBeUndefined();
    // Field numbers 1..4 of SelectMergeProfileRequest, decoded from the raw bytes.
    const rd = protoReader(req?.body as Uint8Array);
    const f = [];
    for (let n = rd.next(); n !== null; n = rd.next()) f.push([n.field, n.value]);
    expect(f.map(([k]) => k)).toEqual([1, 2, 3, 4]);
    expect(text(f[0]?.[1] as Uint8Array)).toBe(TYPE);
    expect(text(f[1]?.[1] as Uint8Array)).toBe('{service_name="web"}');
    expect(f[2]?.[1]).toBe(1_700_000_000_000n);
    expect(f[3]?.[1]).toBe(1_700_003_600_000n);
  });

  it("request bytes match the hex golden (field numbers 1 type, 2 selector, 3 start, 4 end; verified against Pyroscope 2.5.1 in PR5)", async () => {
    const x = h("pyroscope", [select(ok)]);
    const rec = recording(x.http);
    await pyroscopeConnector.fetch({
      source: x.source,
      http: rec.http,
      query: { query: QUERY },
      range,
      limits: x.source.limits,
      signal: sig(),
    });
    const hex = Array.from(rec.requests[0]?.body as Uint8Array, (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
    expect(hex).toBe(
      "0a2b70726f636573735f6370753a6370753a6e616e6f7365636f6e64733a6370753a6e616e6f7365636f6e647312147b736572766963655f6e616d653d22776562227d1880d095ffbc312080adf180bd31",
    );
  });

  it("splits the query at its first { only, and sends {} when there is no selector", async () => {
    const x = h("pyroscope", [
      select(ok, "memory:inuse_space:bytes:space:bytes", '{a="b{c}", d="e"}'),
    ]);
    const r = await run(pyroscopeConnector, x, {
      query: 'memory:inuse_space:bytes:space:bytes{a="b{c}", d="e"}',
    });
    x.fake.assertDone();
    expect(r.dataset.kind).toBe("profile");
    const y = h("pyroscope", [select(ok, "memory:inuse_space:bytes:space:bytes", "{}")]);
    await run(pyroscopeConnector, y, { query: "memory:inuse_space:bytes:space:bytes" });
    y.fake.assertDone();
  });

  it("rounds the injected time to integer ms (time injection)", async () => {
    const r2 = { fromMs: 1000.4, toMs: 5000.6, stepMs: 1000 };
    const x = h("pyroscope", [
      {
        request: {
          method: "POST",
          path: SELECT,
          body: text(
            reqBytes(TYPE, '{service_name="web"}', { fromMs: 1000, toMs: 5001, stepMs: 1 }),
          ),
        },
        response: ok,
      },
    ]);
    await run(pyroscopeConnector, x, { query: QUERY }, { range: r2 });
    x.fake.assertDone();
  });

  it.each([
    ["empty query", { query: "" }],
    ["selector-only query (no profile type)", { query: '{a="b"}' }],
    ["unterminated selector", { query: "t{a=" }],
    ["non-string query", { query: 5 as unknown as string }],
    ["query over 4096 chars", { query: "t{" + "a".repeat(4100) + "}" }],
  ])("%s -> F_QUERY before any request", async (_n, query) => {
    const x = h("pyroscope", []);
    const e = await fails(run(pyroscopeConnector, x, query));
    expect(e.code).toBe("F_QUERY");
    expect(x.fake.calls).toHaveLength(0);
  });

  it("the 6-byte profile real Pyroscope sends for no match is an empty dataset with the type's unit (D-115)", async () => {
    const x = h("pyroscope", [
      select({
        status: 200,
        headers: { "content-type": "application/proto" },
        bodyBase64: b64(Uint8Array.from([0x0a, 0, 0x32, 0, 0x5a, 0])),
      }),
    ]);
    const r = await run(pyroscopeConnector, x, { query: QUERY });
    expect(r.dataset).toEqual({
      kind: "profile",
      unit: "cpu-ns",
      samples: [],
      truncation: { truncated: false, hits: [] },
    });
  });

  it.each([null, "x", 5, ["query"]])(
    "a non-object query (%j) -> F_QUERY before any request",
    async (q) => {
      const x = h("pyroscope", []);
      const e = await fails(run(pyroscopeConnector, x, q as never));
      expect(e.code).toBe("F_QUERY");
      expect(x.fake.calls).toHaveLength(0);
    },
  );

  it("an empty profile takes its unit from the type (bytes, microseconds -> cpu-ns), D-115", async () => {
    const empty = Uint8Array.from([0x0a, 0, 0x32, 0, 0x5a, 0]);
    const y = h("pyroscope", [
      select(
        { status: 200, headers: { "content-type": "application/proto" }, bodyBase64: b64(empty) },
        "memory:inuse_space:bytes:space:bytes",
        "{}",
      ),
    ]);
    const r2 = await run(pyroscopeConnector, y, { query: "memory:inuse_space:bytes:space:bytes" });
    expect(r2.dataset).toMatchObject({ unit: "bytes", samples: [] });
    const z = h("pyroscope", [
      select(
        { status: 200, headers: { "content-type": "application/proto" }, bodyBase64: b64(empty) },
        "wall:wall:microseconds:wall:microseconds",
        "{}",
      ),
    ]);
    const r3 = await run(pyroscopeConnector, z, {
      query: "wall:wall:microseconds:wall:microseconds",
    });
    expect(r3.dataset).toMatchObject({ unit: "cpu-ns", samples: [] });
  });

  it.each([
    ["missing range", null],
    ["inverted range", { fromMs: 5000, toMs: 1000, stepMs: 1000 }],
    ["NaN", { fromMs: Number.NaN, toMs: 1000, stepMs: 1000 }],
  ])("%s -> F_QUERY before any request", async (_n, r) => {
    const x = h("pyroscope", []);
    const e = await fails(run(pyroscopeConnector, x, { query: QUERY }, { range: r }));
    expect(e.code).toBe("F_QUERY");
    expect(x.fake.calls).toHaveLength(0);
  });

  it("maps 401/403 to F_AUTH without leaking the token", async () => {
    for (const status of [401, 403]) {
      const x = h(
        "pyroscope",
        [
          select({
            status,
            bodyJson: { code: "unauthenticated", message: "bad token tok-SECRET-1" },
          }),
        ],
        { auth: { type: "bearer", tokenEnv: "T" } },
        { T: "tok-SECRET-1" },
      );
      const e = await fails(run(pyroscopeConnector, x, { query: QUERY }));
      expect(e.code).toBe("F_AUTH");
      expect(e.message).not.toContain("tok-SECRET-1");
      expect(x.fake.calls[0]?.headers["authorization"]).toBe("Bearer tok-SECRET-1");
    }
  });

  it("maps a Connect error body to F_QUERY with the message cut to 300 and secrets scrubbed", async () => {
    const msg = "invalid label selector tok-SECRET-1 " + "x".repeat(600);
    const x = h(
      "pyroscope",
      [select({ status: 400, bodyJson: { code: "invalid_argument", message: msg } })],
      { auth: { type: "bearer", tokenEnv: "T" } },
      { T: "tok-SECRET-1" },
    );
    const e = await fails(run(pyroscopeConnector, x, { query: QUERY }));
    expect(e.code).toBe("F_QUERY");
    expect(e.status).toBe(400);
    expect(e.message.length).toBeLessThanOrEqual(300);
    expect(e.message).toContain("invalid label selector ***");
    expect(e.message).not.toContain("tok-SECRET-1");
  });

  it("maps 404/500 to F_QUERY, 502/503 and a refused connection to F_UNREACHABLE, 504 to F_TIMEOUT", async () => {
    for (const [status, code] of [
      [404, "F_QUERY"],
      [500, "F_QUERY"],
      [502, "F_UNREACHABLE"],
      [503, "F_UNREACHABLE"],
      [504, "F_TIMEOUT"],
    ] as const) {
      const x = h("pyroscope", [select({ status, body: "nope" })]);
      expect((await fails(run(pyroscopeConnector, x, { query: QUERY }))).code).toBe(code);
    }
    const x = h("pyroscope", [select({ networkError: "ECONNREFUSED" })]);
    expect((await fails(run(pyroscopeConnector, x, { query: QUERY }))).code).toBe("F_UNREACHABLE");
  });

  it("maps a slow answer to F_TIMEOUT", async () => {
    const x = h("pyroscope", [select({ ...ok, delayMs: 300 })], { limits: { timeoutMs: 50 } });
    expect((await fails(run(pyroscopeConnector, x, { query: QUERY }))).code).toBe("F_TIMEOUT");
  });

  it("maps a redirect to F_UNREACHABLE", async () => {
    const x = h("pyroscope", [
      select({ status: 302, headers: { location: "https://other.test/" } }),
    ]);
    expect((await fails(run(pyroscopeConnector, x, { query: QUERY }))).code).toBe("F_UNREACHABLE");
  });

  it("maps a response over maxResponseBytes to F_LIMIT", async () => {
    const x = h("pyroscope", [select({ status: 200, bodyBase64: b64(new Uint8Array(5000)) })], {
      limits: { maxResponseBytes: 1000 },
    });
    expect((await fails(run(pyroscopeConnector, x, { query: QUERY }))).code).toBe("F_LIMIT");
  });

  it("maps a gzip bomb (small on the wire, huge decoded) to F_LIMIT", async () => {
    const bomb = gz(new Uint8Array(20 * 1024 * 1024));
    expect(bomb.byteLength).toBeLessThan(100_000);
    const x = h("pyroscope", [select({ status: 200, bodyBase64: b64(bomb) })], {
      limits: { maxResponseBytes: 1_000_000 },
    });
    expect((await fails(run(pyroscopeConnector, x, { query: QUERY }))).code).toBe("F_LIMIT");
    // Content-Encoding gzip is decoded by the HTTP layer and counted on the decoded bytes.
    const y = h(
      "pyroscope",
      [select({ status: 200, bodyRepeat: { text: "\0", count: 5_000_000 }, gzip: true })],
      { limits: { maxResponseBytes: 1_000_000 } },
    );
    expect((await fails(run(pyroscopeConnector, y, { query: QUERY }))).code).toBe("F_LIMIT");
  });

  it("an empty 200 body is F_QUERY (the pprof adapter needs sample types), never a crash", async () => {
    const x = h("pyroscope", [select({ status: 200, body: "" })]);
    const e = await fails(run(pyroscopeConnector, x, { query: QUERY }));
    expect(e.code).toBe("F_QUERY");
    expect(e.message).toMatch(/^unexpected response from src/);
  });

  it("maps a non-protobuf 200 (HTML page) to F_QUERY with the fixed prefix", async () => {
    const x = h("pyroscope", [select({ status: 200, body: "<html>login</html>" })]);
    const e = await fails(run(pyroscopeConnector, x, { query: QUERY }));
    expect(e.code).toBe("F_QUERY");
    expect(e.message).toMatch(/^unexpected response from src/);
  });

  it("the same profile fetched equals the file fixture (gzip pprof parses to the same data)", async () => {
    const { parseStream } = await import("@miraviz/adapters");
    const { FILE_LIMITS, MAX_FILE_BYTES } = await import("@miraviz/core");
    const file = await parseStream(
      "pprof",
      (async function* () {
        yield gz(cpuPprof());
      })(),
      { limits: FILE_LIMITS, maxBytes: MAX_FILE_BYTES },
    );
    const x = h("pyroscope", [select(ok)]);
    const r = await run(pyroscopeConnector, x, { query: QUERY }, { limits: FILE_LIMITS });
    expect(r.dataset).toEqual(file.dataset);
  });
});

describe("pyroscope probe", () => {
  const probeReq = (response: Interaction["response"]): Interaction => ({
    request: { method: "POST", path: TYPES, headers: { "content-type": "application/proto" } },
    response,
  });
  const pt = (id: string): Uint8Array => protoWrite([{ field: 1, value: id }]);
  const typesBody = protoWrite([
    { field: 1, value: pt("process_cpu:cpu:nanoseconds:cpu:nanoseconds") },
  ]);
  const probe = (x: ReturnType<typeof h>) => pyroscopeConnector.probe(x.source, x.http, sig());

  it("is ok on a 2xx application/proto ProfileTypesResponse", async () => {
    const x = h("pyroscope", [
      probeReq({
        status: 200,
        headers: { "content-type": "application/proto" },
        bodyBase64: b64(typesBody),
      }),
    ]);
    const p = await probe(x);
    x.fake.assertDone();
    expect(p).toMatchObject({ name: "src", type: "pyroscope", ok: true });
    expect(x.fake.calls[0]?.body ?? "").toBe("");
  });

  it("is not ok on an HTML 200, a wrong content type, or a non-proto body", async () => {
    for (const r of [
      { status: 200, headers: { "content-type": "text/html" }, body: "<html></html>" },
      { status: 200, headers: { "content-type": "application/proto" }, body: "<html></html>" },
      { status: 200, headers: { "content-type": "text/html" }, bodyBase64: b64(typesBody) },
      {
        status: 200,
        headers: { "content-type": "application/proto" },
        bodyBase64: b64(new Uint8Array(70000)),
      },
    ]) {
      const x = h("pyroscope", [probeReq(r)]);
      const p = await probe(x);
      expect(p.ok).toBe(false);
      expect(p.error?.code).toBe("F_QUERY");
    }
  });

  it("maps failures to their F_* code and never throws", async () => {
    for (const [r, code] of [
      [{ status: 401, body: "no" }, "F_AUTH"],
      [{ status: 404, body: "no" }, "F_QUERY"],
      [{ status: 503, body: "no" }, "F_UNREACHABLE"],
      [{ networkError: "ECONNREFUSED" }, "F_UNREACHABLE"],
    ] as const) {
      const x = h("pyroscope", [probeReq(r)]);
      const p = await probe(x);
      expect(p.ok).toBe(false);
      expect(p.error?.code).toBe(code);
    }
  });
});

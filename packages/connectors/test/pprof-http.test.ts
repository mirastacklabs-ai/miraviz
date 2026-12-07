import { describe, expect, it } from "vitest";
import { pprofHttpConnector } from "../src/pprof-http.js";
import { CONNECTORS } from "../src/index.js";
import type { Interaction } from "./harness/index.js";
import { CPU_DATASET, b64, cpuPprof, gz, recording } from "./pprof-helpers.js";
import { fails, get, h, range, run } from "./trace-helpers.js";
import { sig } from "./helpers.js";

const body = (): Interaction["response"] => ({
  status: 200,
  headers: { "content-type": "application/octet-stream" },
  bodyBase64: b64(gz(cpuPprof())),
});
const P = (name: string): string => `/debug/pprof/${name}`;

describe("pprof-http fetch", () => {
  it("is registered and timeless", () => {
    expect(CONNECTORS["pprof-http"]).toBe(pprofHttpConnector);
    expect(pprofHttpConnector.timeless).toBe(true);
    expect(pprofHttpConnector.type).toBe("pprof-http");
  });

  it("cpu: GET /debug/pprof/profile?seconds=10 by default, gzip pprof parsed, timeout extended", async () => {
    const x = h("pprof-http", [get(P("profile"), body(), { seconds: "10" })]);
    const rec = recording(x.http);
    const r = await pprofHttpConnector.fetch({
      source: x.source,
      http: rec.http,
      query: { profile: "cpu" },
      range: null,
      limits: x.source.limits,
      signal: sig(),
    });
    x.fake.assertDone();
    expect(r.format).toBe("pprof");
    expect(r.dataset).toEqual(CPU_DATASET);
    expect(rec.requests[0]).toMatchObject({
      method: "GET",
      path: ["debug", "pprof", "profile"],
      params: { seconds: "10" },
      extraTimeoutMs: 10_000,
    });
  });

  it("cpu with explicit seconds; time is never injected (range null, and a range is ignored)", async () => {
    const x = h("pprof-http", [get(P("profile"), body(), { seconds: "5" })]);
    await run(pprofHttpConnector, x, { profile: "cpu", seconds: 5 }, { range: null });
    x.fake.assertDone();
    const y = h("pprof-http", [get(P("profile"), body(), { seconds: "60" })]);
    await run(pprofHttpConnector, y, { profile: "cpu", seconds: 60 }, { range });
    y.fake.assertDone();
  });

  it.each(["heap", "allocs", "goroutine", "mutex", "block"] as const)(
    "%s: GET /debug/pprof/%s with no params and no extra timeout",
    async (profile) => {
      const x = h("pprof-http", [get(P(profile), body())]);
      const rec = recording(x.http);
      const r = await pprofHttpConnector.fetch({
        source: x.source,
        http: rec.http,
        query: { profile },
        range: null,
        limits: x.source.limits,
        signal: sig(),
      });
      x.fake.assertDone();
      expect(r.dataset).toEqual(CPU_DATASET);
      expect(rec.requests[0]?.params).toBeUndefined();
      expect(rec.requests[0]?.extraTimeoutMs).toBeUndefined();
    },
  );

  it("accepts a raw (not gzipped) pprof body too", async () => {
    const x = h("pprof-http", [get(P("heap"), { status: 200, bodyBase64: b64(cpuPprof()) })]);
    expect(
      (await run(pprofHttpConnector, x, { profile: "heap" }, { range: null })).dataset,
    ).toEqual(CPU_DATASET);
  });

  it("keeps the url path prefix (base without /debug/pprof)", async () => {
    const x = h("pprof-http", [get("/svc/debug/pprof/heap", body())], {
      url: "https://backend.test:9000/svc/",
    });
    await run(pprofHttpConnector, x, { profile: "heap" }, { range: null });
    x.fake.assertDone();
  });

  it.each([
    ["unknown profile", { profile: "trace" }],
    ["seconds 0", { profile: "cpu", seconds: 0 }],
    ["seconds 61", { profile: "cpu", seconds: 61 }],
    ["fractional seconds", { profile: "cpu", seconds: 1.5 }],
    ["NaN seconds", { profile: "cpu", seconds: Number.NaN }],
    ["string seconds", { profile: "cpu", seconds: "5" }],
    ["seconds on heap", { profile: "heap", seconds: 5 }],
  ])("%s -> F_QUERY before any request", async (_n, query) => {
    const x = h("pprof-http", []);
    const e = await fails(run(pprofHttpConnector, x, query as never, { range: null }));
    expect(e.code).toBe("F_QUERY");
    expect(x.fake.calls).toHaveLength(0);
  });

  it("cpu timeout = timeoutMs + seconds: a 400 ms answer passes with timeoutMs 50 and seconds 1", async () => {
    const x = h("pprof-http", [get(P("profile"), { ...body(), delayMs: 400 }, { seconds: "1" })], {
      limits: { timeoutMs: 50 },
    });
    const r = await run(pprofHttpConnector, x, { profile: "cpu", seconds: 1 }, { range: null });
    expect(r.dataset.kind).toBe("profile");
  });

  it("still times out past timeoutMs + seconds (F_TIMEOUT), and non-cpu uses timeoutMs alone", async () => {
    const x = h("pprof-http", [get(P("profile"), { ...body(), delayMs: 1500 }, { seconds: "1" })], {
      limits: { timeoutMs: 50 },
    });
    expect(
      (await fails(run(pprofHttpConnector, x, { profile: "cpu", seconds: 1 }, { range: null })))
        .code,
    ).toBe("F_TIMEOUT");
    const y = h("pprof-http", [get(P("heap"), { ...body(), delayMs: 300 })], {
      limits: { timeoutMs: 50 },
    });
    expect(
      (await fails(run(pprofHttpConnector, y, { profile: "heap" }, { range: null }))).code,
    ).toBe("F_TIMEOUT");
  });

  it("maps 401/403 to F_AUTH without leaking the token", async () => {
    const x = h(
      "pprof-http",
      [get(P("heap"), { status: 401, body: "token tok-SECRET-2 rejected" })],
      { auth: { type: "bearer", tokenEnv: "T" } },
      { T: "tok-SECRET-2" },
    );
    const e = await fails(run(pprofHttpConnector, x, { profile: "heap" }, { range: null }));
    expect(e.code).toBe("F_AUTH");
    expect(e.message).not.toContain("tok-SECRET-2");
  });

  it("maps Go's plain-text errors to F_QUERY (cut to 300, scrubbed)", async () => {
    const x = h(
      "pprof-http",
      [
        get(
          P("profile"),
          {
            status: 500,
            body: "Could not enable CPU profiling: tok-SECRET-2 " + "y".repeat(500),
          },
          { seconds: "10" },
        ),
      ],
      { auth: { type: "bearer", tokenEnv: "T" } },
      { T: "tok-SECRET-2" },
    );
    const e = await fails(run(pprofHttpConnector, x, { profile: "cpu" }, { range: null }));
    expect(e.code).toBe("F_QUERY");
    expect(e.message.length).toBeLessThanOrEqual(300);
    expect(e.message).toContain("Could not enable CPU profiling: ***");
    expect(e.message).not.toContain("tok-SECRET-2");
    const y = h("pprof-http", [get(P("heap"), { status: 404, body: "Unknown profile\n" })]);
    const e2 = await fails(run(pprofHttpConnector, y, { profile: "heap" }, { range: null }));
    expect(e2.code).toBe("F_QUERY");
    expect(e2.message).toContain("Unknown profile");
  });

  it("maps unreachable, 502/503, and redirects to F_UNREACHABLE", async () => {
    for (const r of [
      { networkError: "ECONNREFUSED" },
      { status: 503, body: "" },
      { status: 502, body: "" },
      { status: 301, headers: { location: "https://other.test/debug/pprof/heap" } },
    ]) {
      const x = h("pprof-http", [get(P("heap"), r)]);
      expect(
        (await fails(run(pprofHttpConnector, x, { profile: "heap" }, { range: null }))).code,
      ).toBe("F_UNREACHABLE");
    }
  });

  it("caps the compressed body at maxResponseBytes (F_LIMIT)", async () => {
    const x = h(
      "pprof-http",
      [get(P("heap"), { status: 200, bodyBase64: b64(new Uint8Array(5000)) })],
      {
        limits: { maxResponseBytes: 1000 },
      },
    );
    expect(
      (await fails(run(pprofHttpConnector, x, { profile: "heap" }, { range: null }))).code,
    ).toBe("F_LIMIT");
  });

  it("caps the DECOMPRESSED size too: a gzip bomb is F_LIMIT", async () => {
    const bomb = gz(new Uint8Array(20 * 1024 * 1024));
    expect(bomb.byteLength).toBeLessThan(100_000);
    const x = h("pprof-http", [get(P("heap"), { status: 200, bodyBase64: b64(bomb) })], {
      limits: { maxResponseBytes: 1_000_000 },
    });
    const e = await fails(run(pprofHttpConnector, x, { profile: "heap" }, { range: null }));
    expect(e.code).toBe("F_LIMIT");
    // Content-Encoding gzip: counted on the decoded bytes by the HTTP layer.
    const y = h(
      "pprof-http",
      [get(P("heap"), { status: 200, bodyRepeat: { text: "\0", count: 5_000_000 }, gzip: true })],
      { limits: { maxResponseBytes: 1_000_000 } },
    );
    expect(
      (await fails(run(pprofHttpConnector, y, { profile: "heap" }, { range: null }))).code,
    ).toBe("F_LIMIT");
  });

  it("maps a non-pprof 200 (HTML) to F_QUERY with the fixed prefix", async () => {
    const x = h("pprof-http", [get(P("heap"), { status: 200, body: "<html>nope</html>" })]);
    const e = await fails(run(pprofHttpConnector, x, { profile: "heap" }, { range: null }));
    expect(e.code).toBe("F_QUERY");
    expect(e.message).toMatch(/^unexpected response from src/);
  });
});

describe("pprof-http query guard (PR5)", () => {
  it.each([null, "heap", 5, ["heap"]])(
    "a non-object query (%j) -> F_QUERY before any request",
    async (q) => {
      const x = h("pprof-http", []);
      const e = await fails(run(pprofHttpConnector, x, q as never, { range: null }));
      expect(e.code).toBe("F_QUERY");
      expect(x.fake.calls).toHaveLength(0);
    },
  );
});

describe("pprof-http probe", () => {
  const INDEX = `<html><head><title>/debug/pprof/</title></head><body>/debug/pprof/<br>Types of profiles available:
<a href='allocs?debug=1'>allocs</a><a href='goroutine?debug=1'>goroutine</a><a href='heap?debug=1'>heap</a></body></html>`;
  const idx = (response: Interaction["response"]): Interaction => ({
    request: { method: "GET", path: "/debug/pprof/" },
    response,
  });
  const probe = (x: ReturnType<typeof h>) => pprofHttpConnector.probe(x.source, x.http, sig());

  it("is ok on the pprof index page (GET /debug/pprof/ with trailing slash)", async () => {
    const x = h("pprof-http", [
      idx({ status: 200, headers: { "content-type": "text/html; charset=utf-8" }, body: INDEX }),
    ]);
    const p = await probe(x);
    x.fake.assertDone();
    expect(p).toMatchObject({ name: "src", type: "pprof-http", ok: true });
  });

  it("keeps a url path prefix with the trailing slash", async () => {
    const x = h(
      "pprof-http",
      [
        {
          request: { method: "GET", path: "/svc/debug/pprof/" },
          response: { status: 200, body: INDEX },
        },
      ],
      { url: "https://backend.test:9000/svc" },
    );
    expect((await probe(x)).ok).toBe(true);
  });

  it("is not ok on an unrelated 200 page, an empty body, or an oversized body", async () => {
    for (const body of ["<html>welcome</html>", "", INDEX + " ".repeat(70000)]) {
      const x = h("pprof-http", [idx({ status: 200, body })]);
      const p = await probe(x);
      expect(p.ok).toBe(false);
      expect(p.error?.code).toBe("F_QUERY");
    }
  });

  it("maps failures to their F_* code and never throws", async () => {
    for (const [r, code] of [
      [{ status: 401, body: "no" }, "F_AUTH"],
      [{ status: 404, body: "no" }, "F_QUERY"],
      [{ status: 302, headers: { location: "https://o.test/" } }, "F_UNREACHABLE"],
      [{ networkError: "ECONNREFUSED" }, "F_UNREACHABLE"],
    ] as const) {
      const x = h("pprof-http", [idx(r)]);
      const p = await probe(x);
      expect(p.ok).toBe(false);
      expect(p.error?.code).toBe(code);
    }
  });
});

import { describe, expect, it } from "vitest";
import type { Diagnostic } from "../../src/contracts/index.js";
import { DENIED_HEADERS, HEADER_NAME, parseSourcesConfig } from "../../src/sources/index.js";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const FILE = "miraviz.sources.json";

function valid(): Json {
  return {
    sources: {
      "prom-prod": {
        type: "prometheus",
        flavor: "mimir",
        url: "https://prom.example/api/prom",
        auth: { type: "basic", userEnv: "PROM_USER", passwordEnv: "PROM_PASS" },
        headers: { "X-Scope-OrgID": "tenant-1" },
        limits: { maxSeries: 10 },
      },
      logs: { type: "loki", url: "http://loki.test:3100" },
      es: {
        type: "elasticsearch",
        url: "https://es.test:9200",
        auth: { type: "apikey", keyEnv: "ES_KEY" },
      },
    },
  };
}

function check(edit: (c: Json) => void): Diagnostic[] {
  const c = valid();
  edit(c);
  return parseSourcesConfig(JSON.stringify(c), FILE).diagnostics;
}

function expectAt(d: Diagnostic[], pointer: string): Diagnostic {
  const hit = d.find((x) => x.pointer === pointer);
  expect(hit, JSON.stringify(d)).toBeDefined();
  expect(hit!.code).toBe("E_SOURCES_CONFIG");
  expect(hit!.severity).toBe("error");
  expect(hit!.file).toBe(FILE);
  return hit!;
}

describe("parseSourcesConfig", () => {
  it("accepts a valid config and returns it", () => {
    const r = parseSourcesConfig(JSON.stringify(valid()), FILE);
    expect(r.diagnostics).toEqual([]);
    expect(r.config?.sources["logs"]?.type).toBe("loki");
  });

  it("accepts $schema, a BOM and a url path prefix", () => {
    const c = valid();
    c["$schema"] = "https://miraviz.dev/schema/sources-v1.json";
    c.sources.logs.url = "https://host.test/jaeger/api";
    const r = parseSourcesConfig(String.fromCharCode(0xfeff) + JSON.stringify(c), FILE);
    expect(r.diagnostics).toEqual([]);
  });

  it("invalid JSON", () => {
    const r = parseSourcesConfig("{ nope", FILE);
    expect(r.config).toBeUndefined();
    expectAt(r.diagnostics, "");
    expect(r.diagnostics[0]!.message).toContain("not valid JSON");
  });

  it("duplicate key", () => {
    const r = parseSourcesConfig(
      '{"sources":{"a":{"type":"loki","url":"http://x.test","url":"http://y.test"}}}',
      FILE,
    );
    expectAt(r.diagnostics, "");
    expect(r.diagnostics[0]!.message).toContain('duplicate key "url"');
  });

  it("over 256 KiB", () => {
    const r = parseSourcesConfig(`{"sources":{},"$schema":"${"x".repeat(262144)}"}`, FILE);
    expect(r.diagnostics).toHaveLength(1);
    expectAt(r.diagnostics, "");
    expect(r.diagnostics[0]!.message).toContain("256 KiB");
  });

  it("missing sources / empty / too many / bad names", () => {
    expectAt(parseSourcesConfig("{}", FILE).diagnostics, "");
    expectAt(
      check((c) => (c.sources = {})),
      "/sources",
    );
    expectAt(
      check((c) => {
        c.sources = {};
        for (let i = 0; i < 65; i++) c.sources[`s-${i}`] = { type: "loki", url: "http://x.test" };
      }),
      "/sources",
    );
    expectAt(
      check((c) => (c.sources["Bad_Name"] = { type: "loki", url: "http://x.test" })),
      "/sources/Bad_Name",
    );
  });

  it("unknown fields at every level, with did-you-mean", () => {
    expectAt(
      check((c) => (c.extra = 1)),
      "/extra",
    );
    const d = check((c) => (c.sources.logs.urll = "x"));
    expectAt(d, "/sources/logs/urll");
    expectAt(
      check((c) => (c.sources.logs.limits = { maxSerie: 1 })),
      "/sources/logs/limits/maxSerie",
    );
    expectAt(
      check((c) => (c.sources.logs.auth = { type: "none", foo: 1 })),
      "/sources/logs/auth/foo",
    );
  });

  it("unknown type", () => {
    expectAt(
      check((c) => (c.sources.logs.type = "promethus")),
      "/sources/logs/type",
    );
  });

  it.each([
    ["ftp", "ftp://x.test"],
    ["userinfo", "http://user:pw@x.test"],
    ["userinfo no password", "http://user@x.test/path"],
    ["query", "http://x.test/?a=1"],
    ["fragment", "http://x.test/#f"],
    ["no scheme", "x.test"],
    ["too long", `http://x.test/${"a".repeat(2048)}`],
    ["empty host", "http://:80"],
    ["empty host with path", "http://:80/x"],
    ["backslash in host", "http://x.test\\@evil.test"],
    ["backslash in path", "http://x.test/a\\b"],
    ["control char in host", "http://x\u001b.test"],
    ["control char in path", "http://x.test/\u0007a"],
    ["DEL in path", "http://x.test/a\u007f"],
  ])("url %s", (_n, url) => {
    expectAt(
      check((c) => (c.sources.logs.url = url)),
      "/sources/logs/url",
    );
  });

  it("duplicate header names are rejected case-insensitively at the second key", () => {
    const d = expectAt(
      check((c) => (c.sources.logs.headers = { "X-Scope-OrgID": "a", "x-scope-orgid": "b" })),
      "/sources/logs/headers/x-scope-orgid",
    );
    expect(d.message).toContain("duplicates");
  });

  it("exports the denied-header list and header-name pattern", () => {
    expect(DENIED_HEADERS.has("authorization")).toBe(true);
    expect(HEADER_NAME.test("X-Scope-OrgID")).toBe(true);
    expect(HEADER_NAME.test("bad name")).toBe(false);
  });

  it("flavor: wrong value, and not allowed on loki", () => {
    expectAt(
      check((c) => (c.sources["prom-prod"].flavor = "opensearch")),
      "/sources/prom-prod/flavor",
    );
    expectAt(
      check((c) => (c.sources.es.flavor = "mimir")),
      "/sources/es/flavor",
    );
    const d = expectAt(
      check((c) => (c.sources.logs.flavor = "prometheus")),
      "/sources/logs/flavor",
    );
    expect(d.message).toContain("only allowed on prometheus and elasticsearch");
    expect(check((c) => (c.sources.es.flavor = "opensearch"))).toEqual([]);
  });

  it("apikey only with elasticsearch", () => {
    expectAt(
      check((c) => (c.sources.logs.auth = { type: "apikey", keyEnv: "K" })),
      "/sources/logs/auth/type",
    );
    expect(check((c) => (c.sources.es.auth = { type: "bearer", tokenEnv: "T" }))).toEqual([]);
  });

  it("auth shapes", () => {
    expectAt(
      check((c) => (c.sources.logs.auth = { type: "basic", userEnv: "U" })),
      "/sources/logs/auth",
    );
    expectAt(
      check((c) => (c.sources.logs.auth = { type: "bearer" })),
      "/sources/logs/auth",
    );
    expectAt(
      check((c) => (c.sources.logs.auth = { type: "bearer", tokenEnv: "T", keyEnv: "K" })),
      "/sources/logs/auth/keyEnv",
    );
    expectAt(
      check((c) => (c.sources.logs.auth = { type: "oauth" })),
      "/sources/logs/auth/type",
    );
    expectAt(
      check((c) => (c.sources.logs.auth = {})),
      "/sources/logs/auth",
    );
    expectAt(
      check((c) => (c.sources.logs.auth = { type: "none", tokenEnv: "T" })),
      "/sources/logs/auth/tokenEnv",
    );
  });

  it.each(["lower", "1ABC", "A-B", "", "A".repeat(129)])("env-var name %j", (name) => {
    expectAt(
      check((c) => (c.sources.logs.auth = { type: "bearer", tokenEnv: name })),
      "/sources/logs/auth/tokenEnv",
    );
  });

  it.each([
    "Authorization",
    "authorization",
    "PROXY-AUTHORIZATION",
    "Cookie",
    "x-api-key",
    "X-Api-Key",
    "Host",
    "Content-Length",
    "content-type",
    "Transfer-Encoding",
    "CONNECTION",
    "Te",
    "UPGRADE",
  ])("denied header %s", (h) => {
    const d = expectAt(
      check((c) => (c.sources.logs.headers = { [h]: "v" })),
      `/sources/logs/headers/${h}`,
    );
    expect(d.message).toContain("not allowed");
  });

  it("header name, value and count limits", () => {
    expectAt(
      check((c) => (c.sources.logs.headers = { "bad name": "v" })),
      "/sources/logs/headers/bad name",
    );
    expectAt(
      check((c) => (c.sources.logs.headers = { "X-A": "x".repeat(257) })),
      "/sources/logs/headers/X-A",
    );
    expectAt(
      check((c) => (c.sources.logs.headers = { "X-A": "a\nb" })),
      "/sources/logs/headers/X-A",
    );
    expectAt(
      check((c) => (c.sources.logs.headers = { "X-A": 1 })),
      "/sources/logs/headers/X-A",
    );
    const many: Record<string, string> = {};
    for (let i = 0; i < 21; i++) many[`X-H${i}`] = "v";
    expectAt(
      check((c) => (c.sources.logs.headers = many)),
      "/sources/logs/headers",
    );
  });

  it("limits are positive integers", () => {
    expectAt(
      check((c) => (c.sources.logs.limits = { maxSeries: 0 })),
      "/sources/logs/limits/maxSeries",
    );
    expectAt(
      check((c) => (c.sources.logs.limits = { timeoutMs: 1.5 })),
      "/sources/logs/limits/timeoutMs",
    );
    expectAt(
      check((c) => (c.sources.logs.limits = { maxLogLines: "9" })),
      "/sources/logs/limits/maxLogLines",
    );
  });

  it("diagnostics are sorted by pointer and deterministic", () => {
    const text = JSON.stringify(
      (() => {
        const c = valid();
        c.sources.logs.url = "ftp://x";
        c.sources.es.flavor = "mimir";
        c.zzz = 1;
        return c;
      })(),
    );
    const a = parseSourcesConfig(text, FILE).diagnostics;
    const b = parseSourcesConfig(text, FILE).diagnostics;
    expect(a).toEqual(b);
    expect(a.map((d) => d.pointer)).toEqual(
      [...a.map((d) => d.pointer)].sort((x, y) => (x < y ? -1 : 1)),
    );
    expect(a.length).toBe(3);
  });
});

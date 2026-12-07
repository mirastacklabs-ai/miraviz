// C3b (C3 review part A2, user decisions U1/U3): headersEnv, the wider header denylist, printable-ASCII header values,
// limit maxima and the plain-http credential rule in parseSourcesConfig.
import { describe, expect, it } from "vitest";
import type { Diagnostic } from "../../src/contracts/index.js";
import {
  DENIED_HEADERS,
  HEADER_VALUE,
  LIMIT_MAXIMA,
  parseSourcesConfig,
  plainHttpRefused,
  sendsSecrets,
} from "../../src/sources/index.js";
import schema from "../../../../schema/sources-v1.json";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const FILE = "miraviz.sources.json";

function base(): Json {
  return { sources: { s: { type: "loki", url: "https://loki.test" } } };
}
function check(edit: (s: Json) => void): Diagnostic[] {
  const c = base();
  edit(c.sources.s);
  return parseSourcesConfig(JSON.stringify(c), FILE).diagnostics;
}
function expectAt(d: Diagnostic[], pointer: string): Diagnostic {
  const hit = d.find((x) => x.pointer === pointer);
  expect(hit, JSON.stringify(d)).toBeDefined();
  expect(hit!.code).toBe("E_SOURCES_CONFIG");
  return hit!;
}

describe("U3 headersEnv", () => {
  it("accepts a map of header name to env-var name, next to literal headers", () => {
    const c = base();
    c.sources.s.headers = { "X-Scope-OrgID": "team-a" };
    c.sources.s.headersEnv = { "X-Grafana-Token": "MIRAVIZ_GRAFANA_TOKEN" };
    const r = parseSourcesConfig(JSON.stringify(c), FILE);
    expect(r.diagnostics).toEqual([]);
    expect(r.config?.sources["s"]?.headersEnv).toEqual({
      "X-Grafana-Token": "MIRAVIZ_GRAFANA_TOKEN",
    });
  });

  it("values must be env-var names", () => {
    const d = expectAt(
      check((s) => (s.headersEnv = { "X-T": "lower" })),
      "/sources/s/headersEnv/X-T",
    );
    expect(d.message).toContain("env-var name");
  });

  it("names follow the header-name pattern", () => {
    const d = expectAt(
      check((s) => (s.headersEnv = { "bad name": "T" })),
      "/sources/s/headersEnv/bad name",
    );
    expect(d.message).toContain("header name");
  });

  it.each(["Authorization", "cookie", "Host", "Accept-Encoding", "keep-alive"])(
    "the same denylist applies: %s",
    (h) => {
      const d = expectAt(
        check((s) => (s.headersEnv = { [h]: "T" })),
        `/sources/s/headersEnv/${h}`,
      );
      expect(d.message).toContain("not allowed");
    },
  );

  it("case-insensitive duplicates inside headersEnv", () => {
    expectAt(
      check((s) => (s.headersEnv = { "X-T": "A", "x-t": "B" })),
      "/sources/s/headersEnv/x-t",
    );
  });

  it("a header name may not be in both maps (case-insensitive)", () => {
    const d = expectAt(
      check((s) => {
        s.headers = { "X-Scope-OrgID": "a" };
        s.headersEnv = { "x-scope-orgid": "T" };
      }),
      "/sources/s/headersEnv/x-scope-orgid",
    );
    expect(d.message).toContain("both headers and headersEnv");
  });

  it("at most 20 entries", () => {
    const many: Record<string, string> = {};
    for (let i = 0; i < 21; i++) many[`X-H${i}`] = "T";
    expectAt(
      check((s) => (s.headersEnv = many)),
      "/sources/s/headersEnv",
    );
  });
});

describe("A2-Q04 header denylist and values", () => {
  it.each(["keep-alive", "expect", "proxy-connection", "trailer", "accept", "accept-encoding"])(
    "%s is denied",
    (h) => {
      expect(DENIED_HEADERS.has(h)).toBe(true);
      expectAt(
        check((s) => (s.headers = { [h.toUpperCase()]: "v" })),
        `/sources/s/headers/${h.toUpperCase()}`,
      );
    },
  );

  it.each([
    ["DEL", "a\u007fb"],
    ["non-ASCII", "café"],
    ["line separator", "a b"],
    ["CR", "a\rb"],
  ])("a value with %s is refused", (_n, v) => {
    expect(HEADER_VALUE.test(v)).toBe(false);
    const d = expectAt(
      check((s) => (s.headers = { "X-A": v })),
      "/sources/s/headers/X-A",
    );
    expect(d.message).toContain("printable ASCII");
  });

  it("printable ASCII and tab are accepted", () => {
    expect(HEADER_VALUE.test("a\tb ~!")).toBe(true);
    expect(check((s) => (s.headers = { "X-A": "team a\t~" }))).toEqual([]);
  });
});

describe("A2-Q05 limit maxima", () => {
  const defs = (
    schema as { $defs: { Limits: { properties: Record<string, { maximum: number }> } } }
  ).$defs;
  it("schema maxima equal LIMIT_MAXIMA", () => {
    const fromSchema = Object.fromEntries(
      Object.entries(defs.Limits.properties).map(([k, v]) => [k, v.maximum]),
    );
    expect(fromSchema).toEqual({ ...LIMIT_MAXIMA });
  });

  it.each(Object.entries(LIMIT_MAXIMA))("%s: the maximum passes, one more fails", (k, max) => {
    expect(check((s) => (s.limits = { [k]: max }))).toEqual([]);
    const d = expectAt(
      check((s) => (s.limits = { [k]: max + 1 })),
      `/sources/s/limits/${k}`,
    );
    expect(d.code).toBe("E_SOURCES_CONFIG");
  });
});

describe("U1 credentials over plain http", () => {
  it.each([
    ["bearer", { auth: { type: "bearer", tokenEnv: "MIRAVIZ_T" } }],
    ["basic", { auth: { type: "basic", userEnv: "U", passwordEnv: "P" } }],
    ["headersEnv", { headersEnv: { "X-T": "MIRAVIZ_T" } }],
  ])("%s to a non-loopback http host is refused", (_n, extra) => {
    const d = expectAt(
      check((s) => Object.assign(s, { url: "http://loki.example:3100" }, extra)),
      "/sources/s/url",
    );
    expect(d.message).toContain("https");
  });

  it.each([
    "http://127.0.0.1:3100",
    "http://[::1]:3100",
    "http://localhost:3100",
    "http://LOCALHOST",
  ])("loopback %s is allowed", (url) => {
    expect(
      check((s) => Object.assign(s, { url, auth: { type: "bearer", tokenEnv: "T" } })),
    ).toEqual([]);
  });

  it("https is allowed, and plain http without credentials too", () => {
    expect(check((s) => (s.auth = { type: "bearer", tokenEnv: "T" }))).toEqual([]);
    expect(check((s) => (s.url = "http://loki.example"))).toEqual([]);
    expect(
      check((s) => Object.assign(s, { url: "http://loki.example", auth: { type: "none" } })),
    ).toEqual([]);
    expect(check((s) => Object.assign(s, { url: "http://loki.example", headersEnv: {} }))).toEqual(
      [],
    );
  });

  it("lookalikes of loopback are refused", () => {
    for (const u of ["http://127.0.0.2", "http://localhost.example", "http://127.0.0.1.nip.io"]) {
      expect(plainHttpRefused(new URL(u)), u).toBe(true);
    }
    expect(sendsSecrets({ auth: null, headersEnv: null })).toBe(false);
  });
});

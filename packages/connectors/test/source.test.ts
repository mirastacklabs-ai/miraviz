import { describe, expect, it } from "vitest";
import { DEFAULT_LIMITS, isFetchError, type FetchError, type SourceDef } from "@miraviz/core";
import { resolveSource } from "../src/index.js";

const base = { type: "loki", url: "https://backend.test:9000" } as const;

function fail(def: SourceDef, env: Record<string, string> = {}): FetchError {
  try {
    resolveSource("s", def, env);
  } catch (e) {
    if (isFetchError(e)) return e;
    throw e;
  }
  throw new Error("expected throw");
}

describe("resolveSource", () => {
  it("overlays limits on DEFAULT_LIMITS and keeps name, type, flavor, url", () => {
    const s = resolveSource(
      "p",
      { type: "prometheus", flavor: "mimir", url: "http://x.test/prom", limits: { maxSeries: 5 } },
      {},
    );
    expect(s.limits).toEqual({ ...DEFAULT_LIMITS, maxSeries: 5 });
    expect(Object.isFrozen(s.limits)).toBe(true);
    expect([s.name, s.type, s.flavor, s.url.href]).toEqual([
      "p",
      "prometheus",
      "mimir",
      "http://x.test/prom",
    ]);
    expect(resolveSource("l", base, {}).flavor).toBeUndefined();
  });

  it("missing or empty env var -> F_AUTH naming only the variable", () => {
    for (const env of [{} as Record<string, string>, { MIRAVIZ_T: "" }]) {
      const e = fail({ ...base, auth: { type: "bearer", tokenEnv: "MIRAVIZ_T" } }, env);
      expect(e.code).toBe("F_AUTH");
      expect(e.message).toBe("env var MIRAVIZ_T is not set");
    }
    expect(
      fail({ ...base, auth: { type: "basic", userEnv: "U", passwordEnv: "MIRAVIZ_P" } }, { U: "u" })
        .message,
    ).toBe("env var MIRAVIZ_P is not set");
  });

  it("does not read inherited env names", () => {
    const e = fail({ ...base, auth: { type: "bearer", tokenEnv: "MIRAVIZ_toString" } }, {});
    expect(e.code).toBe("F_AUTH");
    expect(() =>
      resolveSource("s", { ...base, auth: { type: "bearer", tokenEnv: "toString" } }, {}),
    ).toThrow(/not allowed/);
  });

  it("apikey only for elasticsearch", () => {
    expect(fail({ ...base, auth: { type: "apikey", keyEnv: "K" } }, { K: "k" }).code).toBe(
      "F_AUTH",
    );
    expect(() =>
      resolveSource(
        "e",
        { type: "elasticsearch", url: "https://x.test", auth: { type: "apikey", keyEnv: "K" } },
        { K: "k" },
      ),
    ).not.toThrow();
  });

  it("header deny-list (case-insensitive)", () => {
    for (const h of [
      "Host",
      "Content-Length",
      "Transfer-Encoding",
      "Connection",
      "TE",
      "Content-Type",
      "Authorization",
      "Cookie",
      "X-Api-Key",
      "Proxy-Authorization",
      "Upgrade",
      "authorization",
    ]) {
      const e = fail({ ...base, headers: { [h]: "v" } });
      expect(e.code, h).toBe("F_QUERY");
    }
    expect(() =>
      resolveSource("s", { ...base, headers: { "X-Scope-OrgID": "t" } }, {}),
    ).not.toThrow();
  });

  it("rejects header injection and bad names", () => {
    expect(fail({ ...base, headers: { "X-A": "a\r\nX-B: b" } }).code).toBe("F_QUERY");
    expect(fail({ ...base, headers: { "bad name": "a" } }).code).toBe("F_QUERY");
  });

  it("rejects urls with credentials or odd schemes", () => {
    expect(fail({ ...base, url: "http://u:p@x.test" }).code).toBe("F_QUERY");
    expect(fail({ ...base, url: "ftp://x.test" }).code).toBe("F_QUERY");
    expect(fail({ ...base, url: "nope" }).code).toBe("F_QUERY");
  });
});

describe("internals", () => {
  it("the class exposes no static accessor for the secrets", () => {
    const s = resolveSource("p", base, {});
    const ctor = (s as unknown as { constructor: Record<string, unknown> }).constructor;
    expect(ctor["internals"]).toBeUndefined();
    expect(Object.getOwnPropertyNames(ctor).filter((n) => typeof ctor[n] === "function")).toEqual(
      [],
    );
  });
});

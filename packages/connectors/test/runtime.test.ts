import { describe, expect, it } from "vitest";
import {
  FetchError,
  MiravizError,
  isFetchError,
  isMiravizError,
  type Connector,
  type ConnectorRequest,
  type ConnectorResult,
  type SourcesConfig,
} from "@miraviz/core";
import {
  CONNECTORS,
  createConnectorRuntime,
  resolveSource,
  type RuntimeOptions,
} from "../src/index.js";
import { createSharedHttp } from "../src/http.js";
import { effectiveLimits } from "../src/runtime.js";
import { createFakeFetch } from "./harness/index.js";
import { sig } from "./helpers.js";

const result: ConnectorResult = {
  dataset: undefined as never,
  format: "prometheus-matrix",
  truncation: { truncated: false, hits: [] },
};

function connector(
  type: Connector["type"],
  fetch: (r: ConnectorRequest) => Promise<ConnectorResult>,
  probe?: Connector["probe"],
): Connector {
  return {
    type,
    timeless: false,
    fetch,
    probe: probe ?? (async (s) => ({ name: s.name, type: s.type, ok: true, latencyMs: 1 })),
  };
}

const config: SourcesConfig = {
  sources: {
    prom: {
      type: "prometheus",
      url: "https://prom.test:9090",
      auth: { type: "bearer", tokenEnv: "MIRAVIZ_PT" },
    },
    loki: {
      type: "loki",
      url: "https://loki.test:3100",
      auth: { type: "bearer", tokenEnv: "LT" },
      limits: { maxLogLines: 50 },
    },
  },
};
const env = { MIRAVIZ_PT: "prom-token-fake", LT: "loki-token-fake" };

function rt(connectors: RuntimeOptions["connectors"], e: Record<string, string> = env) {
  const fake = createFakeFetch({ interactions: [] });
  return createConnectorRuntime({
    config,
    env: e,
    http: createSharedHttp({ fetch: fake.fetch }),
    connectors: connectors ?? {},
  });
}
const q = { expr: "up" };
const caught = (p: Promise<unknown>): Promise<FetchError> =>
  p.then(
    () => {
      throw new Error("expected rejection");
    },
    (e: unknown) => {
      if (!isFetchError(e)) throw e;
      return e;
    },
  );

describe("registry", () => {
  it("holds every connector type", () => {
    expect(Object.keys(CONNECTORS)).toEqual([
      "prometheus",
      "loki",
      "victorialogs",
      "elasticsearch",
      "jaeger",
      "tempo",
      "zipkin",
      "pyroscope",
      "pprof-http",
    ]);
    expect(Object.isFrozen(CONNECTORS)).toBe(true);
  });
  it("a type with no connector -> F_QUERY, not a crash", async () => {
    const e = await caught(
      createConnectorRuntime({ config, env, connectors: {} }).fetch("loki", q, null, {
        signal: sig(),
      }),
    );
    expect(e.code).toBe("F_QUERY");
    expect(e.message).toContain("no connector for type loki");
  });
});

describe("createConnectorRuntime", () => {
  it("passes a resolved source, bound client, limits and range to the connector", async () => {
    let seen: ConnectorRequest | undefined;
    const r = rt({
      prometheus: connector("prometheus", async (req) => {
        seen = req;
        return result;
      }),
    });
    const range = { fromMs: 1, toMs: 2, stepMs: 1 };
    const out = await r.fetch("prom", q, range, { metricTypeOverride: "gauge", signal: sig() });
    expect(out).toBe(result);
    expect(seen?.source.name).toBe("prom");
    expect(seen?.range).toBe(range);
    expect(seen?.metricTypeOverride).toBe("gauge");
    expect(seen?.limits).toEqual(seen?.source.limits);
    expect(typeof seen?.http.request).toBe("function");
  });

  it("applies query.limit as min() to the governing limit", () => {
    const lokiDef = config.sources["loki"];
    if (lokiDef === undefined) throw new Error("fixture");
    const s = resolveSource("l", lokiDef, env);
    expect(effectiveLimits(s, { expr: "x", limit: 10 }).maxLogLines).toBe(10);
    expect(effectiveLimits(s, { expr: "x", limit: 1000 }).maxLogLines).toBe(50);
    const j = resolveSource("j", { type: "jaeger", url: "https://j.test" }, {});
    expect(effectiveLimits(j, { service: "a", limit: 7 }).maxTracesPerSearch).toBe(7);
    expect(effectiveLimits(j, { service: "a", limit: 700 }).maxTracesPerSearch).toBe(100);
  });

  it("unknown source -> F_QUERY", async () => {
    const e = await caught(rt({}).fetch("nope", q, null, { signal: sig() }));
    expect(e.code).toBe("F_QUERY");
  });

  it("resolution is lazy: a missing env var for an unused source never fails", async () => {
    const r = rt({ loki: connector("loki", async () => result) }, { LT: "x" });
    await expect(r.fetch("loki", q, null, { signal: sig() })).resolves.toBe(result);
    const e = await caught(r.fetch("prom", q, null, { signal: sig() }));
    expect(e.code).toBe("F_AUTH");
    expect(e.message).toBe("env var MIRAVIZ_PT is not set");
  });

  it("wraps adapter E_PARSE -> F_QUERY and E_FILE_TOO_LARGE -> F_LIMIT", async () => {
    const parse = rt({
      prometheus: connector("prometheus", async () => {
        throw new MiravizError("E_PARSE", "invalid JSON: Unexpected token <");
      }),
    });
    const e1 = await caught(parse.fetch("prom", q, null, { signal: sig() }));
    expect(e1.code).toBe("F_QUERY");
    expect(e1.message).toBe("unexpected response from prom: invalid JSON: Unexpected token <");

    const big = rt({
      prometheus: connector("prometheus", async () => {
        throw new MiravizError("E_FILE_TOO_LARGE", "input exceeds the limit of 10 bytes");
      }),
    });
    const e2 = await caught(big.fetch("prom", q, null, { signal: sig() }));
    expect(e2.code).toBe("F_LIMIT");
  });

  it("scrubs secrets from FetchErrors a connector throws, and from unexpected errors", async () => {
    const leak = rt({
      prometheus: connector("prometheus", async () => {
        throw new FetchError("F_QUERY", "echo prom-token-fake");
      }),
    });
    const e1 = await caught(leak.fetch("prom", q, null, { signal: sig() }));
    expect(e1.message).not.toContain("prom-token-fake");
    const other = rt({
      prometheus: connector("prometheus", async () => {
        throw new Error("boom prom-token-fake \u001b[31m");
      }),
    });
    const e2 = await caught(other.fetch("prom", q, null, { signal: sig() }));
    expect(e2.message).not.toContain("prom-token-fake");
  });

  it("exposes no env or secrets on the runtime object", () => {
    const r = rt({});
    expect(Object.keys(r).sort()).toEqual(["fetch", "probe", "sources"]);
    expect(JSON.stringify(r)).not.toContain("prom-token-fake");
  });
});

describe("probe", () => {
  it("re-scrubs the error message of a returned (not thrown) probe result", async () => {
    const r = rt({
      prometheus: connector(
        "prometheus",
        async () => result,
        async (s) => ({
          name: s.name,
          type: s.type,
          ok: false,
          latencyMs: 1,
          error: { code: "F_AUTH", message: "bad token prom-token-fake rejected" },
        }),
      ),
    });
    const p = await r.probe("prom", sig());
    expect(p.error?.code).toBe("F_AUTH");
    expect(p.error?.message).not.toContain("prom-token-fake");
    expect(p.error?.message).toContain("***");
  });
  it("returns the connector's result", async () => {
    const r = rt({ prometheus: connector("prometheus", async () => result) });
    const p = await r.probe("prom", sig());
    expect(p).toMatchObject({ name: "prom", type: "prometheus", ok: true });
  });
  it("never throws: missing env, connector errors, unknown source", async () => {
    const r = rt(
      {
        prometheus: connector("prometheus", async () => result),
        loki: connector(
          "loki",
          async () => result,
          async () => {
            throw new Error("kaboom");
          },
        ),
      },
      { LT: "x" },
    );
    const a = await r.probe("prom", sig());
    expect(a.ok).toBe(false);
    expect(a.error?.code).toBe("F_AUTH");
    const b = await r.probe("loki", sig());
    expect(b.ok).toBe(false);
    expect(b.error?.code).toBe("F_QUERY");
    const c = await r.probe("zzz", sig());
    expect(c.ok).toBe(false);
    expect(typeof c.latencyMs).toBe("number");
  });
  it("scrubs and reports connector FetchErrors", async () => {
    const r = rt({
      prometheus: connector(
        "prometheus",
        async () => result,
        async () => {
          throw new FetchError("F_UNREACHABLE", "cannot reach prom-token-fake");
        },
      ),
    });
    const a = await r.probe("prom", sig());
    expect(a.error?.code).toBe("F_UNREACHABLE");
    expect(a.error?.message).not.toContain("prom-token-fake");
  });
});

describe("C3b: config errors from resolveSource", () => {
  it("probe throws E_SOURCES_CONFIG (not a probe outcome); fetch rejects with it", async () => {
    const config = {
      sources: {
        gh: {
          type: "loki",
          url: "https://l.test",
          auth: { type: "bearer", tokenEnv: "GITHUB_TOKEN" },
        },
      },
    } as SourcesConfig;
    const r = createConnectorRuntime({ config, env: {} });
    const e = await r.probe("gh", sig()).then(
      () => undefined,
      (x: unknown) => x,
    );
    expect(isMiravizError(e)).toBe(true);
    expect((e as MiravizError).diagnostics[0]?.code).toBe("E_SOURCES_CONFIG");
    expect((e as MiravizError).message).toContain("GITHUB_TOKEN");
    await expect(r.fetch("gh", { expr: "x" }, null, { signal: sig() })).rejects.toThrow(
      /GITHUB_TOKEN is not allowed/,
    );
  });
});

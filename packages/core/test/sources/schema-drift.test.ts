// Drift guard: `schema/sources-v1.json` and the hand-written `SourcesConfig` types (contracts §4) must agree.
// Compile-time: exhaustive key records and assignability fixtures fail `typecheck` when a type gains or loses a field.
// Run-time: the schema's key sets and enums equal the same lists, and valid examples round-trip the parser.
import { describe, expect, it } from "vitest";
import schema from "../../../../schema/sources-v1.json";
import type {
  Auth,
  ElasticsearchSource,
  FetchLimits,
  PrometheusSource,
  SourceCommon,
  SourcesConfig,
} from "../../src/contracts/index.js";
import { parseSourcesConfig } from "../../src/sources/index.js";

// Each record lists every key of its type exactly once (a missing or extra key is a compile error).
const COMMON: Record<keyof SourceCommon, true> = {
  url: true,
  auth: true,
  headers: true,
  headersEnv: true,
  limits: true,
};
const LIMITS: Record<keyof FetchLimits, true> = {
  maxSeries: true,
  maxPointsPerSeries: true,
  maxLogLines: true,
  maxSpansPerTrace: true,
  maxTracesPerSearch: true,
  timeoutMs: true,
  maxResponseBytes: true,
  maxConcurrency: true,
};
const AUTH_KEYS: Record<"type" | "userEnv" | "passwordEnv" | "tokenEnv" | "keyEnv", true> = {
  type: true,
  userEnv: true,
  passwordEnv: true,
  tokenEnv: true,
  keyEnv: true,
};
type AuthKey = Auth extends infer A ? (A extends unknown ? keyof A : never) : never;
const AUTH_COVERS: Record<AuthKey, true> = AUTH_KEYS;
const TYPES: Record<SourcesConfig["sources"][string]["type"], true> = {
  prometheus: true,
  loki: true,
  victorialogs: true,
  elasticsearch: true,
  jaeger: true,
  tempo: true,
  zipkin: true,
  pyroscope: true,
  "pprof-http": true,
};
const PROM_FLAVORS: Record<NonNullable<PrometheusSource["flavor"]>, true> = {
  prometheus: true,
  victoriametrics: true,
  thanos: true,
  mimir: true,
  cortex: true,
};
const ES_FLAVORS: Record<NonNullable<ElasticsearchSource["flavor"]>, true> = {
  elasticsearch: true,
  opensearch: true,
};

const EXAMPLES = [
  {
    $schema: "x",
    sources: {
      p: {
        type: "prometheus",
        flavor: "thanos",
        url: "https://prom.test/api",
        auth: { type: "basic", userEnv: "U", passwordEnv: "P" },
        headers: { "X-Scope-OrgID": "t" },
        headersEnv: { "X-Token": "MIRAVIZ_X_TOKEN" },
        limits: {
          maxSeries: 1,
          maxPointsPerSeries: 1,
          maxLogLines: 1,
          maxSpansPerTrace: 1,
          maxTracesPerSearch: 1,
          timeoutMs: 1,
          maxResponseBytes: 1,
          maxConcurrency: 1,
        },
      },
      e: {
        type: "elasticsearch",
        flavor: "opensearch",
        url: "https://es.test",
        auth: { type: "apikey", keyEnv: "K" },
      },
      l: { type: "loki", url: "https://l.test", auth: { type: "bearer", tokenEnv: "T" } },
      n: { type: "tempo", url: "http://t.test", auth: { type: "none" } },
    },
  },
] satisfies SourcesConfig[];

const sorted = (o: object): string[] => Object.keys(o).sort();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const defs = (schema as any).$defs;

describe("sources schema <-> SourcesConfig types", () => {
  it("source, limits and auth key sets match", () => {
    expect(sorted(defs.SourceDef.properties)).toEqual(
      sorted({ ...COMMON, type: true, flavor: true }),
    );
    expect(sorted(defs.Limits.properties)).toEqual(sorted(LIMITS));
    expect(sorted(defs.Auth.properties)).toEqual(sorted(AUTH_COVERS));
    expect(sorted((schema as { properties: object }).properties)).toEqual(["$schema", "sources"]);
  });

  it("type and flavor enums match", () => {
    expect([...defs.SourceDef.properties.type.enum].sort()).toEqual(sorted(TYPES));
    expect([...defs.SourceDef.properties.flavor.enum].sort()).toEqual(
      sorted({ ...PROM_FLAVORS, ...ES_FLAVORS }),
    );
  });

  it.each(EXAMPLES.map((e, i) => [i, e] as const))("valid example %i round-trips", (_i, ex) => {
    const r = parseSourcesConfig(JSON.stringify(ex), "miraviz.sources.json");
    expect(r.diagnostics).toEqual([]);
    expect(r.config).toEqual(ex);
  });
});

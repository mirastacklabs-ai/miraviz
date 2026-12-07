// Connector test harness. HOW LATER TASKS (MT6, PR4, TR4, LG4) USE IT
//
//   import { connectorHarness, loadFixture } from "./harness/index.js";
//
//   const h = connectorHarness({
//     def: { type: "prometheus", url: "https://prom.test:9090", auth: { type: "bearer", tokenEnv: "T" } },
//     env: { T: "fake-token-123" },                    // obviously fake values only
//     fixture: loadFixture("prometheus-range"),        // test/fixtures/prometheus-range.json (or an inline object)
//   });
//   const result = await prometheusConnector.fetch({
//     source: h.source, http: h.http, query: { expr: "up" }, range, limits: h.source.limits,
//     signal: new AbortController().signal,
//   });
//   h.fake.assertDone();                               // every recorded request was made, none unexpected
//   expect(h.fake.calls[0].headers.authorization).toBe("Bearer fake-token-123");   // secrets asserted here, never in JSON
//
// Fixture JSON format and the supported behaviours (gzip, chunked streams, delays, 3xx, network errors) are
// documented at the top of fake-fetch.ts. Full pipeline tests can use `h.runtime({ prometheus: connector })`.
// Connector code builds errors ONLY with fetchError()/backendError() from src/errors.ts (they scrub secrets); never
// `new FetchError(...)` (a test greps src/ for it). Internal helpers (createSharedHttp, buildUrl, parseEnvFile, ...)
// are imported from the src module files, not from the package index, which exports only the public surface.
// Hostnames must be localhost, 127.0.0.1 or *.test/*.example/*.invalid: the fake refuses everything else, and the
// real network is never touched.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type Connector,
  type ConnectorRuntime,
  type ConnectorType,
  type HttpClient,
  type ResolvedSource,
  type SourceDef,
} from "@miraviz/core";
import { createConnectorRuntime, resolveSource } from "../../src/index.js";
import { createSharedHttp } from "../../src/http.js";
import { createFakeFetch, type FakeFetch, type Fixture } from "./fake-fetch.js";

export * from "./fake-fetch.js";

const here = dirname(fileURLToPath(import.meta.url));

export function loadFixture(name: string): Fixture {
  return JSON.parse(readFileSync(join(here, "..", "fixtures", `${name}.json`), "utf8")) as Fixture;
}

export interface ConnectorHarness {
  source: ResolvedSource;
  http: HttpClient;
  fake: FakeFetch;
  runtime(connectors: Partial<Record<ConnectorType, Connector>>): ConnectorRuntime;
}

export function connectorHarness(opts: {
  def: SourceDef;
  fixture: Fixture;
  env?: Record<string, string>;
  name?: string;
}): ConnectorHarness {
  const name = opts.name ?? "src";
  const env = opts.env ?? {};
  const fake = createFakeFetch(opts.fixture);
  const shared = createSharedHttp({ fetch: fake.fetch });
  const source = resolveSource(name, opts.def, env);
  return {
    source,
    http: shared.client(source),
    fake,
    runtime: (connectors) =>
      createConnectorRuntime({
        config: { sources: { [name]: opts.def } },
        env,
        http: shared,
        connectors,
      }),
  };
}

// M2a: every code in the error registry (contracts §8) has a failing-fixture test that triggers it from a failing input
// through the real public code path (CLI `--json`, with the real adapters, validator, connectors and live server) and
// asserts the emitted code plus the exit code (plan §11) or HTTP status. `TRIGGERS` is typed as a Record over every
// DiagnosticCode and a second test compares its keys to ERROR_CODES, so a new code without a fixture fails here.
//
// Backends: recorded fixtures (tests/fixtures/errors/) and a stub HTTP server on 127.0.0.1 inside this file. Never a
// real endpoint, never the docker compose stack.
// E_INTERNAL: no input can reach it, so it is triggered by injecting a throwing stage through the CLI `Deps.stages`.
// E_OUTPUT_TOO_LARGE: needs a > 25 MiB output; an injected `html.renderPage` returns one, the size check is the real one.
import { cpSync, mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { ERROR_CODES } from "../packages/core/src/index.js";
import type { Diagnostic, DiagnosticCode, PipelineDeps } from "../packages/core/src/index.js";
import { logTableData, renderTableSvg } from "../packages/html/src/index.js";
import { run } from "../packages/cli/src/index.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const ERRORS = join(HERE, "fixtures", "errors");
const METRIC_RULES = join(ERRORS, "metric-rules");

/** What one trigger observed: the diagnostics, plus the CLI exit code or the HTTP status of the live server. */
interface Observed {
  diagnostics: Array<Pick<Diagnostic, "code"> & { severity?: Diagnostic["severity"] }>;
  exit?: number;
  status?: number;
}
type Trigger = () => Promise<Observed>;

// ---------- helpers ----------

const tmpDirs: string[] = [];
const closers: Array<() => Promise<void>> = [];
afterAll(async () => {
  try {
    for (const c of closers) await c();
  } finally {
    for (const d of tmpDirs) rmSync(d, { recursive: true, force: true });
  }
});

/** A scratch working directory, optionally seeded with fixture files from tests/fixtures/errors/. */
function scratch(files: Record<string, string | object> = {}, fixtures: string[] = []): string {
  const dir = mkdtempSync(join(tmpdir(), "miraviz-m2a-"));
  tmpDirs.push(dir);
  for (const f of fixtures) cpSync(join(ERRORS, f), join(dir, f), { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), typeof content === "string" ? content : JSON.stringify(content));
  }
  return dir;
}

interface Cli {
  exit: number;
  diagnostics: Observed["diagnostics"];
  doc: Record<string, unknown>;
}

async function cli(
  cwd: string,
  argv: string[],
  stages?: Partial<PipelineDeps>,
  env: Record<string, string> = {},
): Promise<Cli> {
  let out = "";
  const exit = await run(
    [...argv, "--json"],
    { out: (s) => (out += s), err: () => undefined },
    { cwd, env, clock: { nowMs: () => Date.parse("2026-12-06T12:00:00.000Z") }, stages },
  );
  const doc = JSON.parse(out) as {
    diagnostics?: Observed["diagnostics"];
    entries?: Array<{ error?: Observed["diagnostics"][number] }>; // `fetch`: one error per failed entry
  };
  const entryErrors = (doc.entries ?? []).flatMap((e) => (e.error ? [e.error] : []));
  return { exit, doc, diagnostics: [...(doc.diagnostics ?? []), ...entryErrors] };
}

const observed = (r: Cli): Observed => ({ diagnostics: r.diagnostics, exit: r.exit });
const validateFixture =
  (name: string, cwd = ERRORS): Trigger =>
  async () =>
    observed(await cli(cwd, ["validate", name]));
const validateMetricRule =
  (name: string): Trigger =>
  async () =>
    observed(await cli(METRIC_RULES, ["validate", `${name}.miraviz.json`]));

// ---------- stub backend on 127.0.0.1 ----------

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

async function stub(handler: Handler): Promise<string> {
  const server: Server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(
    () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  );
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

const matrix = (series: number) =>
  JSON.stringify({
    status: "success",
    data: {
      resultType: "matrix",
      result: Array.from({ length: series }, (_, i) => ({
        metric: { __name__: "up", job: `j${i}` },
        values: [
          [1700000000, "1"],
          [1700000015, "2"],
        ],
      })),
    },
  });
const json = (res: ServerResponse, status: number, body: string): void => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(body);
};

const SPEC = {
  version: "1",
  title: "T",
  ask: "A",
  time: { from: "now-1h", to: "now" },
  data: { m: { source: "prom", query: { expr: "up" } } },
  panels: [{ id: "p", title: "P", intent: "trend", data: "m", chart: "line", rationale: "r" }],
};
const sourcesFor = (url: string, limits: Record<string, number> = {}) => ({
  sources: {
    prom: { type: "prometheus", url, limits },
    logs: { type: "loki", url },
  },
});

/** `miraviz fetch` of one source entry against a stub that answers with `handler`. */
const fetchFrom =
  (handler: Handler, limits: Record<string, number> = {}): Trigger =>
  async () => {
    const url = await stub(handler);
    const cwd = scratch({
      "s.miraviz.json": SPEC,
      "miraviz.sources.json": sourcesFor(url, limits),
      ".gitignore": ".miraviz/\n",
    });
    return observed(await cli(cwd, ["fetch", "s.miraviz.json"]));
  };

// ---------- live server (serve --live through the CLI) ----------

interface Reply {
  status: number;
  body: string;
}
function httpCall(
  url: string,
  opts: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const r = httpRequest(url, { method: opts.method ?? "GET", headers: opts.headers }, (res) => {
      let body = "";
      res.on("data", (c: Buffer) => (body += c.toString("utf8")));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    r.on("error", reject);
    r.end(opts.body);
  });
}

/** Starts the real `serve --live`, sends one request built from (base, token), stops the server. */
const live =
  (request: (base: string, token: string) => Promise<Reply>): Trigger =>
  async () => {
    const cwd = scratch({}, ["no-snapshot.miraviz.json", "miraviz.sources.json"]);
    let out = "";
    let stop: () => void = () => undefined;
    const shutdown = new Promise<void>((r) => (stop = r));
    const code = run(
      ["serve", "--live", "no-snapshot.miraviz.json", "--no-open", "--json"],
      { out: (s) => (out += s), err: () => undefined },
      { cwd, env: {}, openUrl: () => undefined, untilShutdown: () => shutdown },
    );
    try {
      let exited: number | undefined;
      void code.then((c) => (exited = c));
      for (let i = 0; i < 500 && !out.includes("\n") && exited === undefined; i++) {
        await new Promise((r) => setTimeout(r, 10));
      }
      if (!out.includes("\n")) {
        throw new Error(`serve --live did not start (exit ${exited}): ${JSON.stringify(out)}`);
      }
      const started = JSON.parse(out.split("\n")[0] ?? "") as { url: string; port: number };
      const token = new URL(started.url).searchParams.get("token") ?? "";
      const reply = await request(`http://127.0.0.1:${started.port}`, token);
      const body = JSON.parse(reply.body) as { error: { code: DiagnosticCode; severity?: never } };
      // the live envelope is { error: { code, message } }: no severity to read, so none is reported
      return { status: reply.status, diagnostics: [{ code: body.error.code }] };
    } finally {
      stop();
      await code.catch(() => undefined); // never mask the error thrown above
    }
  };

// ---------- the table: one failing fixture per code ----------

const TRIGGERS: Record<DiagnosticCode, Trigger> = {
  // spec parse and schema (validate)
  E_SPEC_PARSE: validateFixture("spec-parse.miraviz.json"),
  E_SCHEMA: validateFixture("schema.miraviz.json"),
  E_UNKNOWN_FIELD: validateFixture("unknown-field.miraviz.json"),
  E_DUPLICATE_ID: validateFixture("duplicate-id.miraviz.json"),
  E_UNKNOWN_DATA_REF: validateFixture("unknown-data-ref.miraviz.json"),
  E_TIME: validateFixture("time-required.miraviz.json"),
  E_TRANSFORM_KIND: validateFixture("transform-kind.miraviz.json"),
  E_SOURCE_TYPE: async () => {
    // `fetch --source <dataId>=<name>` to a source of another connector type (contracts §9). Fails before any network.
    const cwd = scratch({}, ["no-snapshot.miraviz.json", "miraviz.sources.json"]);
    return observed(await cli(cwd, ["fetch", "no-snapshot.miraviz.json", "--source", "m=logs"]));
  },
  E_COUNTER_NO_RATE: validateMetricRule("counter-no-rate"),
  E_HIST_RAW_BUCKETS: validateMetricRule("hist-raw-buckets"),
  E_TOO_MANY_SERIES: validateMetricRule("too-many-series"),
  E_INTENT_CHART_MISMATCH: validateFixture("intent-chart.miraviz.json"),
  E_SIGNAL_CHART_MISMATCH: validateFixture("signal-chart.miraviz.json"),
  E_UNKNOWN_LABEL: validateFixture("unknown-label.miraviz.json"),
  E_UNIT_MIX: validateMetricRule("unit-mix"),
  E_SOURCE_UNKNOWN: validateFixture("source-unknown.miraviz.json"),
  E_QUERY_SHAPE: validateFixture("query-shape.miraviz.json"),
  E_NO_SNAPSHOT: validateFixture("no-snapshot.miraviz.json"),

  // input errors (exit 2)
  E_USAGE: async () => observed(await cli(scratch(), ["bogus"])),
  E_PATH: async () => observed(await cli(ERRORS, ["validate", "../package.json"])),
  E_FILE_NOT_FOUND: validateFixture("missing.miraviz.json"),
  E_FILE_EXISTS: async () => {
    const cwd = scratch({ "s.miraviz.json": "{}" });
    return observed(await cli(cwd, ["init", "s.miraviz.json"]));
  },
  E_FILE_TOO_LARGE: async () => {
    // a 2 MiB spec file exceeds the spec size cap
    const cwd = scratch({ "big.miraviz.json": "{}" + " ".repeat(2 * 1024 * 1024) });
    return observed(await cli(cwd, ["validate", "big.miraviz.json"]));
  },
  E_FORMAT_UNKNOWN: async () => observed(await cli(ERRORS, ["profile", "unknown-format.bin"])),
  E_PARSE: async () => observed(await cli(ERRORS, ["profile", "bad-matrix.json"])),
  E_SOURCES_CONFIG: async () =>
    observed(await cli(join(ERRORS, "bad-sources"), ["sources", "list"])),
  E_OUTPUT_TOO_LARGE: async () => {
    const cwd = scratch({}, ["data"]);
    writeFileSync(
      join(cwd, "ok.miraviz.json"),
      JSON.stringify({
        version: "1",
        title: "t",
        ask: "a",
        data: { g: { file: "data/gauge.json" } },
        panels: [
          { id: "p", title: "p", intent: "trend", data: "g", chart: "line", rationale: "r" },
        ],
      }),
    );
    const html: PipelineDeps["html"] = {
      renderPage: () => "x".repeat(26 * 1024 * 1024),
      tableSvg: renderTableSvg,
      logTable: logTableData,
    };
    return observed(
      await cli(cwd, ["render", "ok.miraviz.json", "--html", "--out", "out"], { html }),
    );
  },

  // internal (exit 3): injected failing dependency
  E_INTERNAL: async () => {
    const cwd = scratch({}, ["data"]);
    writeFileSync(
      join(cwd, "ok.miraviz.json"),
      JSON.stringify({
        version: "1",
        title: "t",
        ask: "a",
        data: { g: { file: "data/gauge.json" } },
        panels: [
          { id: "p", title: "p", intent: "trend", data: "g", chart: "line", rationale: "r" },
        ],
      }),
    );
    let calls = 0;
    const transform = {
      apply: () => {
        calls++;
        throw new Error("boom");
      },
    } as unknown as PipelineDeps["transform"];
    const r = observed(await cli(cwd, ["validate", "ok.miraviz.json"], { transform }));
    // the failure must come from the injected stage, not from a stub or a fallback catch
    expect(calls, "the injected transform stage ran").toBeGreaterThan(0);
    return r;
  },

  // backend failures (exit 4): `fetch` against a stub on 127.0.0.1
  F_AUTH: fetchFrom((_req, res) => json(res, 401, '{"status":"error","error":"unauthorized"}')),
  F_TIMEOUT: fetchFrom(() => undefined, { timeoutMs: 150 }),
  F_QUERY: fetchFrom((_req, res) =>
    json(res, 400, '{"status":"error","errorType":"bad_data","error":"parse error"}'),
  ),
  F_UNREACHABLE: async () => {
    const cwd = scratch({
      "s.miraviz.json": SPEC,
      "miraviz.sources.json": sourcesFor("http://127.0.0.1:9"), // the discard port: connection refused
      ".gitignore": ".miraviz/\n",
    });
    return observed(await cli(cwd, ["fetch", "s.miraviz.json"]));
  },
  F_LIMIT: fetchFrom((_req, res) => json(res, 200, matrix(20)), { maxResponseBytes: 200 }),

  // warnings: asserted as warnings, exit 0
  W_LOG_SCALE: validateMetricRule("log-scale"),
  W_GAPS: validateMetricRule("gaps"),
  W_STACKED_GAUGE: validateMetricRule("stacked-gauge"),
  W_TRUNCATED: async () => {
    const url = await stub((_req, res) => json(res, 200, matrix(3)));
    const cwd = scratch({
      "s.miraviz.json": SPEC,
      "miraviz.sources.json": sourcesFor(url, { maxSeries: 1 }),
      ".gitignore": ".miraviz/\n",
    });
    await cli(cwd, ["fetch", "s.miraviz.json"]);
    return observed(await cli(cwd, ["validate", "s.miraviz.json"]));
  },
  W_STALE_SNAPSHOT: async () => {
    const url = await stub((_req, res) => json(res, 200, matrix(1)));
    const cwd = scratch({
      "s.miraviz.json": SPEC,
      "miraviz.sources.json": sourcesFor(url),
      ".gitignore": ".miraviz/\n",
    });
    await cli(cwd, ["fetch", "s.miraviz.json"]);
    writeFileSync(
      join(cwd, "s.miraviz.json"),
      JSON.stringify({ ...SPEC, data: { m: { source: "prom", query: { expr: "up == 1" } } } }),
    );
    return observed(await cli(cwd, ["validate", "s.miraviz.json"]));
  },
  W_SNAPSHOTS_NOT_IGNORED: async () => {
    const url = await stub((_req, res) => json(res, 200, matrix(1)));
    const cwd = scratch({
      "s.miraviz.json": SPEC,
      "miraviz.sources.json": sourcesFor(url),
    }); // no .gitignore
    return observed(await cli(cwd, ["fetch", "s.miraviz.json"]));
  },

  // live server (HTTP only): the status is asserted, there is no exit code
  E_TOKEN: live((base) => httpCall(`${base}/api/panels/p/data`, { method: "POST", body: "{}" })),
  E_HOST: live((base, token) =>
    httpCall(`${base}/?token=${token}`, { headers: { host: "evil.test" } }),
  ),
  E_REQUEST: live((base, token) =>
    httpCall(`${base}/api/panels/p/data`, { headers: { "x-miraviz-token": token } }),
  ),
  E_NOT_FOUND: live((base, token) => httpCall(`${base}/nope?token=${token}`)),
};

// ---------- the tests ----------

/** HTTP status each live-server trigger emits (E_REQUEST: the emitter picks, this trigger is a wrong method). */
const EXPECTED_STATUS: Partial<Record<DiagnosticCode, number>> = { E_REQUEST: 405 };

describe("every error code has a failing-fixture test", () => {
  it("the table covers exactly the codes in the registry", () => {
    expect(Object.keys(TRIGGERS).sort()).toEqual(Object.keys(ERROR_CODES).sort());
  });

  for (const code of Object.keys(ERROR_CODES) as DiagnosticCode[]) {
    const info = ERROR_CODES[code];
    it(`${code} (${info.severity}) is emitted by its failing fixture`, async () => {
      const got = await (TRIGGERS[code] as Trigger)();
      const hit = got.diagnostics.find((d) => d.code === code);
      expect(hit, `diagnostics: ${JSON.stringify(got.diagnostics)}`).toBeDefined();
      if (hit?.severity !== undefined) expect(hit.severity).toBe(info.severity);
      if (info.severity === "error") {
        // the code under test is the primary (first) error, not a bystander
        const first = got.diagnostics.find((d) => d.severity !== "warning");
        expect(first?.code, `diagnostics: ${JSON.stringify(got.diagnostics)}`).toBe(code);
      }
      if (info.severity === "warning") {
        expect(got.exit, "a warning never fails the command").toBe(0);
      } else if (info.exit !== null) {
        expect(got.exit).toBe(info.exit);
      } else {
        expect(got.exit).toBeUndefined();
        expect(got.status).toBe(EXPECTED_STATUS[code] ?? info.http);
      }
    }, 15_000);
  }
});

// Second fixtures for the path and size codes: on a data `file` entry, not only on the spec path (C3 review D2).
describe("E_PATH and E_FILE_TOO_LARGE on a data file entry", () => {
  const specFor = (file: string) => ({
    version: "1",
    title: "t",
    ask: "a",
    data: { d: { file } },
    panels: [{ id: "p", title: "p", intent: "trend", data: "d", chart: "line", rationale: "r" }],
  });
  it("E_PATH: a data file outside the working directory", async () => {
    const cwd = scratch({ "s.miraviz.json": specFor("../outside.json") });
    const got = observed(await cli(cwd, ["validate", "s.miraviz.json"]));
    expect(got.diagnostics[0]?.code).toBe("E_PATH");
    expect(got.exit).toBe(2);
  });
  it("E_FILE_TOO_LARGE: a data file over the size cap (sparse, nothing is written)", async () => {
    const cwd = scratch({ "s.miraviz.json": specFor("big.csv"), "big.csv": "" });
    truncateSync(join(cwd, "big.csv"), 500 * 1024 * 1024 + 1);
    const got = observed(await cli(cwd, ["validate", "s.miraviz.json"]));
    expect(got.diagnostics[0]?.code).toBe("E_FILE_TOO_LARGE");
    expect(got.exit).toBe(2);
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  FetchError,
  type Connector,
  type ConnectorRequest,
  type ConnectorResult,
  type ConnectorType,
  type Dataset,
  type FetchErrorCode,
} from "@miraviz/core";
import { parseFile } from "@miraviz/adapters";
import { readSnapshot } from "@miraviz/snapshot";
import { run } from "../src/index.js";

const SECRET = "tok-s3cr3t-value-123";
const NOW = Date.parse("2026-12-06T12:00:00.000Z");
const NONE = { truncated: false, hits: [] };
let cwd: string;
let outside: string;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "miraviz-p8-cli-"));
  outside = mkdtempSync(join(tmpdir(), "miraviz-p8-out-"));
});
afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

const SOURCES = {
  sources: {
    prom: {
      type: "prometheus",
      flavor: "mimir",
      url: "https://prom.test",
      auth: { type: "bearer", tokenEnv: "MIRAVIZ_PROM_TOKEN" },
    },
    "prom-two": { type: "prometheus", url: "http://prom2.test" },
    logs: { type: "loki", url: "http://loki.test" },
    pprof: { type: "pprof-http", url: "http://app.test" },
    needs: {
      type: "tempo",
      url: "https://tempo.test",
      auth: { type: "bearer", tokenEnv: "MIRAVIZ_NOPE" },
    },
  },
};

function spec(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: "1",
    title: "T",
    ask: "A",
    time: { from: "now-1h", to: "now" },
    data: {
      latency: { source: "prom", query: { expr: "up" } },
      archive: { file: "latency.json" },
    },
    panels: [
      { id: "p1", title: "P", intent: "trend", data: "latency", chart: "line", rationale: "r" },
    ],
    ...over,
  };
}

function put(rel: string, content: unknown): void {
  const full = join(cwd, rel);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, typeof content === "string" ? content : JSON.stringify(content));
}
const setup = (s: unknown = spec(), sources: unknown = SOURCES): void => {
  put("s.miraviz.json", s);
  put("miraviz.sources.json", sources);
  put(".gitignore", "node_modules\n.miraviz/\n");
};

const metric: Dataset = {
  kind: "metric",
  series: [
    {
      labels: { job: "api" },
      points: [
        [1000, 1],
        [2000, 2],
      ],
    },
  ],
  meta: { type: "gauge" },
  truncation: NONE,
};
const trace: Dataset = {
  kind: "trace",
  spans: [
    {
      traceId: "aa",
      spanId: "bb",
      name: "n",
      service: "s",
      startNs: 1700000000123456789n,
      endNs: 1700000000223456789n,
      status: "ok",
      attrs: {},
    },
  ],
  truncation: NONE,
};
const profile: Dataset = {
  kind: "profile",
  samples: [{ stack: ["a"], value: 1 }],
  unit: "count",
  truncation: NONE,
};

type Handler = (req: ConnectorRequest) => Promise<ConnectorResult> | ConnectorResult;
const ok = (
  dataset: Dataset,
  format: ConnectorResult["format"] = "prometheus-matrix",
): ConnectorResult => ({
  dataset,
  format,
  truncation: dataset.truncation,
});

interface Calls {
  reqs: Array<{ source: string; range: ConnectorRequest["range"]; query: unknown }>;
}
function connector(type: ConnectorType, calls: Calls, h: Handler): Connector {
  return {
    type,
    timeless: type === "pprof-http",
    fetch: async (req) => {
      calls.reqs.push({ source: req.source.name, range: req.range, query: req.query });
      return h(req);
    },
    probe: async (s) => ({ name: s.name, type: s.type, ok: true, latencyMs: 1 }),
  };
}

async function exec(
  argv: string[],
  opts: { env?: Record<string, string>; h?: Handler; types?: ConnectorType[]; calls?: Calls } = {},
) {
  const calls = opts.calls ?? { reqs: [] };
  const connectors: Partial<Record<ConnectorType, Connector>> = {};
  for (const t of opts.types ?? ["prometheus", "loki", "pprof-http", "tempo"]) {
    connectors[t] = connector(t, calls, opts.h ?? (() => ok(metric)));
  }
  let out = "";
  let err = "";
  const code = await run(
    argv,
    { out: (s) => (out += s), err: (s) => (err += s) },
    {
      cwd,
      env: opts.env ?? { MIRAVIZ_PROM_TOKEN: SECRET },
      runtime: { connectors },
      clock: { nowMs: () => NOW },
    },
  );
  return { code, out, err, calls, json: out.startsWith("{") ? JSON.parse(out) : undefined };
}

const snapFile = ".miraviz/snapshots/s/latency.json";
const diagCodes = (j: any): string[] =>
  [
    ...(j.diagnostics ?? []),
    ...(j.entries ?? []).flatMap((e: any) => (e.error ? [e.error] : [])),
  ].map((d: any) => d.code);

describe("fetch: success", () => {
  it("writes the snapshot and prints the exact --json document", async () => {
    setup();
    const r = await exec(["fetch", "s.miraviz.json", "--json"]);
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(r.out.endsWith("\n")).toBe(true);
    expect(r.json).toEqual({
      ok: true,
      entries: [
        {
          connector: "prometheus",
          count: 1,
          dataId: "latency",
          file: snapFile,
          kind: "metric",
          ok: true,
          source: "prom",
          truncation: NONE,
        },
      ],
      diagnostics: [],
    });
    // canonical: sorted keys, no whitespace
    expect(r.out).toBe(
      '{"diagnostics":[],"entries":[{"connector":"prometheus","count":1,"dataId":"latency","file":".miraviz/snapshots/s/latency.json","kind":"metric","ok":true,"source":"prom","truncation":{"hits":[],"truncated":false}}],"ok":true}\n',
    );
    const snap = await readSnapshot(join(cwd, snapFile), cwd);
    expect(snap).toMatchObject({
      miravizSnapshot: 1,
      spec: { file: "s.miraviz.json", dataId: "latency" },
      provenance: {
        type: "source",
        source: "prom",
        connector: "prometheus",
        flavor: "mimir",
        query: { expr: "up" },
        fetchedAt: "2026-12-06T12:00:00.000Z",
        format: "prometheus-matrix",
        range: { from: "now-1h", to: "now", fromMs: NOW - 3_600_000, toMs: NOW, stepMs: 5000 },
      },
    });
    expect(snap.miravizVersion).toMatch(/\d/);
    // the connector got the resolved range and the spec query unchanged
    expect(r.calls.reqs).toEqual([
      {
        source: "prom",
        range: { fromMs: NOW - 3_600_000, toMs: NOW, stepMs: 5000 },
        query: { expr: "up" },
      },
    ]);
  });

  it("snapshot bytes are deterministic with an injected clock, and parseFile reads them back", async () => {
    setup();
    await exec(["fetch", "s.miraviz.json"]);
    const a = readFileSync(join(cwd, snapFile));
    await exec(["fetch", "s.miraviz.json"]);
    expect(Buffer.compare(a, readFileSync(join(cwd, snapFile)))).toBe(0);
    const loaded = await parseFile(snapFile, {
      cwd,
      limits: (await import("@miraviz/core")).FILE_LIMITS,
      maxBytes: 1e9,
    });
    expect(loaded.dataset).toEqual(metric);
    expect(loaded.provenance).toMatchObject({ type: "source", source: "prom" });
  });

  it("human output lists entries; warnings go to stderr", async () => {
    setup();
    rmSync(join(cwd, ".gitignore"));
    const r = await exec(["fetch", "s.miraviz.json"]);
    expect(r.code).toBe(0);
    expect(r.out).toBe(`ok latency metric 1 -> ${snapFile}\n`);
    expect(r.err).toMatch(/^warning W_SNAPSHOTS_NOT_IGNORED \.gitignore#: /);
  });

  it("round-trips trace spans (bigint ns) and profiles", async () => {
    setup(
      spec({
        data: {
          tr: { source: "needs", query: { traceId: "0af7651916cd43dd" } },
          pf: { source: "pprof", query: { profile: "heap" } },
        },
        panels: [
          { id: "p1", title: "P", intent: "trend", data: "tr", chart: "line", rationale: "r" },
        ],
      }),
    );
    const r = await exec(["fetch", "s.miraviz.json", "--json"], {
      env: { MIRAVIZ_NOPE: "x" },
      h: (req) => (req.source.name === "pprof" ? ok(profile, "pprof") : ok(trace, "otlp-traces")),
    });
    expect(r.code).toBe(0);
    const tr = await parseFile(".miraviz/snapshots/s/tr.json", {
      cwd,
      limits: (await import("@miraviz/core")).FILE_LIMITS,
      maxBytes: 1e9,
    });
    expect(tr.dataset).toEqual(trace);
    // pprof-http is timeless: no range sent, none recorded
    expect(r.calls.reqs.find((c) => c.source === "pprof")?.range).toBeNull();
    expect(
      (await readSnapshot(join(cwd, ".miraviz/snapshots/s/pf.json"), cwd)).provenance.range,
    ).toBeNull();
  });

  it("D-184: a fetched profile is a deterministic version-2 snapshot without secrets", async () => {
    setup(
      spec({
        data: { pf: { source: "pprof", query: { profile: "heap" } } },
        panels: [
          { id: "p1", title: "P", intent: "trend", data: "pf", chart: "line", rationale: "r" },
        ],
      }),
    );
    const pf = join(cwd, ".miraviz/snapshots/s/pf.json");
    const rich: Dataset = {
      kind: "profile",
      samples: [
        { stack: ["main", "a"], value: 1 },
        { stack: ["main", "b"], value: 2 },
        { stack: ["main", "a"], value: 3 },
      ],
      unit: "count",
      truncation: NONE,
    };
    const run1 = await exec(["fetch", "s.miraviz.json"], { h: () => ok(rich, "pprof") });
    expect(run1.code).toBe(0);
    const first = readFileSync(pf);
    const run2 = await exec(["fetch", "s.miraviz.json"], { h: () => ok(rich, "pprof") });
    expect(run2.code).toBe(0);
    expect(readFileSync(pf).equals(first)).toBe(true);
    const text = first.toString("utf8");
    const parsed = JSON.parse(text);
    expect(parsed.miravizSnapshot).toBe(2);
    expect(parsed.data.names).toEqual(["main", "a", "b"]);
    expect(parsed.data.stacks).toEqual([
      [0, 1],
      [0, 2],
    ]);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("app.test");
    expect((await readSnapshot(pf, cwd)).data.kind).toBe("profile");
  });

  it("spec without time works when only pprof-http entries exist (D-12)", async () => {
    const s = spec({ data: { pf: { source: "pprof", query: { profile: "cpu", seconds: 5 } } } });
    delete s["time"];
    s["panels"] = [
      { id: "p1", title: "P", intent: "trend", data: "pf", chart: "line", rationale: "r" },
    ];
    setup(s);
    const r = await exec(["fetch", "s.miraviz.json", "--json"], { h: () => ok(profile, "pprof") });
    expect(r.code).toBe(0);
  });

  it("--from/--to override spec.time; a pinned step is kept", async () => {
    setup(spec({ time: { from: "now-1h", to: "now", step: "30s" } }));
    const r = await exec([
      "fetch",
      "s.miraviz.json",
      "--from",
      "2026-12-06T00:00:00Z",
      "--to",
      "2026-12-06T06:00:00Z",
    ]);
    expect(r.code).toBe(0);
    expect(r.calls.reqs[0]?.range).toEqual({
      fromMs: Date.parse("2026-12-06T00:00:00Z"),
      toMs: Date.parse("2026-12-06T06:00:00Z"),
      stepMs: 30_000,
    });
    const snap = await readSnapshot(join(cwd, snapFile), cwd);
    expect(snap.provenance.range).toMatchObject({
      from: "2026-12-06T00:00:00Z",
      to: "2026-12-06T06:00:00Z",
    });
  });

  it("--data selects entries; --source overrides with the same type", async () => {
    setup(
      spec({
        data: {
          latency: { source: "prom", query: { expr: "up" } },
          errors: { source: "logs", query: { expr: '{app="x"}' } },
        },
      }),
    );
    const r = await exec([
      "fetch",
      "s.miraviz.json",
      "--data",
      "latency",
      "--source",
      "latency=prom-two",
      "--json",
    ]);
    expect(r.code).toBe(0);
    expect(r.json.entries.map((e: any) => e.dataId)).toEqual(["latency"]);
    expect((await readSnapshot(join(cwd, snapFile), cwd)).provenance.source).toBe("prom-two");
    expect(existsSync(join(cwd, ".miraviz/snapshots/s/errors.json"))).toBe(false);
    expect(r.calls.reqs).toHaveLength(1);
  });

  it("a spec with no source entries fetches nothing and succeeds", async () => {
    setup(
      spec({
        data: { archive: { file: "latency.json" } },
        panels: [
          { id: "p1", title: "P", intent: "trend", data: "archive", chart: "line", rationale: "r" },
        ],
      }),
    );
    const r = await exec(["fetch", "s.miraviz.json", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json.entries).toEqual([]);
  });
});

describe("fetch: W_SNAPSHOTS_NOT_IGNORED", () => {
  it.each([[".miraviz"], [".miraviz/"], ["/.miraviz"], ["/.miraviz/"], ["a\r\n.miraviz/\r\nb"]])(
    "no warning for %j",
    async (line) => {
      setup();
      put(".gitignore", line + "\n");
      expect((await exec(["fetch", "s.miraviz.json", "--json"])).json.diagnostics).toEqual([]);
    },
  );
  it.each([[null], [""], ["# .miraviz/"], [".miraviz/*"], [".miraviz/snapshots"], ["x.miraviz"]])(
    "warns for %j",
    async (content) => {
      setup();
      if (content === null) rmSync(join(cwd, ".gitignore"));
      else put(".gitignore", content);
      const r = await exec(["fetch", "s.miraviz.json", "--json"]);
      expect(r.code).toBe(0);
      expect(r.json.ok).toBe(true);
      expect(r.json.diagnostics).toEqual([
        {
          code: "W_SNAPSHOTS_NOT_IGNORED",
          file: ".gitignore",
          message: ".miraviz/ is not in .gitignore; snapshots may contain sensitive data",
          pointer: "",
          severity: "warning",
          suggestion: 'add ".miraviz/" to .gitignore',
        },
      ]);
    },
  );
});

describe("fetch: review fixes", () => {
  const noTime = (): void => {
    const s = spec();
    delete s["time"];
    setup(s);
  };
  it("D-37: --from and --to together satisfy the missing spec time", async () => {
    noTime();
    const r = await exec(["fetch", "s.miraviz.json", "--from", "now-2h", "--to", "now", "--json"]);
    expect(r.code).toBe(0);
    const snap = await readSnapshot(join(cwd, snapFile), cwd);
    expect(snap.provenance.range).toMatchObject({ from: "now-2h", to: "now", stepMs: 10000 });
  });
  it("D-37: E_TIME without flags; one flag alone is E_USAGE", async () => {
    noTime();
    expect(diagCodes((await exec(["fetch", "s.miraviz.json", "--json"])).json)).toContain("E_TIME");
    const r = await exec(["fetch", "s.miraviz.json", "--from", "now-1h", "--json"]);
    expect(r.code).toBe(2);
  });
  it("snapshot files are written with mode 0600 (D-34)", async () => {
    setup();
    await exec(["fetch", "s.miraviz.json", "--json"]);
    expect(statSync(join(cwd, snapFile)).mode & 0o777).toBe(0o600);
  });
  it("--source __proto__=x is an unknown data id (E_USAGE), not a crash", async () => {
    setup();
    const r = await exec(["fetch", "s.miraviz.json", "--source", "__proto__=prom", "--json"]);
    expect(r.code).toBe(2);
    expect(diagCodes(r.json)).toEqual(["E_USAGE"]);
  });
  it("usage messages sanitize user-supplied ids", async () => {
    setup();
    const r = await exec(["fetch", "s.miraviz.json", "--source", "bad\u001b[31mid=prom", "--json"]);
    expect(r.out).not.toContain("\u001b");
  });
  it("D-36: no warning when nothing was written (all entries failed, or none to fetch)", async () => {
    setup();
    rmSync(join(cwd, ".gitignore"));
    const failed = await exec(["fetch", "s.miraviz.json", "--json"], {
      h: () => {
        throw new FetchError("F_UNREACHABLE", "down");
      },
    });
    expect(failed.json.diagnostics).toEqual([]);
    expect(diagCodes(failed.json)).toEqual(["F_UNREACHABLE"]);
    setup(
      spec({
        data: { archive: { file: "latency.json" } },
        panels: [
          { id: "p1", title: "P", intent: "trend", data: "archive", chart: "line", rationale: "r" },
        ],
      }),
    );
    rmSync(join(cwd, ".gitignore"));
    expect((await exec(["fetch", "s.miraviz.json", "--json"])).json.diagnostics).toEqual([]);
  });
  it("a .gitignore that is a directory or a FIFO is not read, and still warns", async () => {
    setup();
    rmSync(join(cwd, ".gitignore"));
    mkdirSync(join(cwd, ".gitignore"));
    expect(diagCodes((await exec(["fetch", "s.miraviz.json", "--json"])).json)).toEqual([
      "W_SNAPSHOTS_NOT_IGNORED",
    ]);
    rmSync(join(cwd, ".gitignore"), { recursive: true });
    execFileSync("mkfifo", [join(cwd, ".gitignore")]);
    expect(diagCodes((await exec(["fetch", "s.miraviz.json", "--json"])).json)).toEqual([
      "W_SNAPSHOTS_NOT_IGNORED",
    ]);
  });
  it("only the first 1 MiB of .gitignore is read", async () => {
    setup();
    put(".gitignore", `${"#".repeat(1_048_576)}\n.miraviz/\n`);
    expect(diagCodes((await exec(["fetch", "s.miraviz.json", "--json"])).json)).toEqual([
      "W_SNAPSHOTS_NOT_IGNORED",
    ]);
  });
});

describe("fetch: usage and spec errors (nothing fetched)", () => {
  const cases: Array<[string, string[], string, number, (() => void)?]> = [
    ["no spec", ["fetch"], "E_USAGE", 2],
    ["two specs", ["fetch", "a", "b"], "E_USAGE", 2],
    ["unknown flag", ["fetch", "s.miraviz.json", "--nope"], "E_USAGE", 2],
    ["flag without value", ["fetch", "s.miraviz.json", "--data"], "E_USAGE", 2],
    ["--from alone", ["fetch", "s.miraviz.json", "--from", "now-1h"], "E_USAGE", 2],
    ["--to alone", ["fetch", "s.miraviz.json", "--to", "now"], "E_USAGE", 2],
    ["bad --from", ["fetch", "s.miraviz.json", "--from", "yesterday", "--to", "now"], "E_USAGE", 2],
    ["bad --source form", ["fetch", "s.miraviz.json", "--source", "latency"], "E_USAGE", 2],
    [
      "--source twice",
      ["fetch", "s.miraviz.json", "--source", "latency=prom", "--source", "latency=prom-two"],
      "E_USAGE",
      2,
    ],
    ["--data on a file entry", ["fetch", "s.miraviz.json", "--data", "archive"], "E_USAGE", 2],
    [
      "--source on a file entry",
      ["fetch", "s.miraviz.json", "--source", "archive=prom"],
      "E_USAGE",
      2,
    ],
    ["--source unknown data id", ["fetch", "s.miraviz.json", "--source", "zzz=prom"], "E_USAGE", 2],
    ["--data unknown id", ["fetch", "s.miraviz.json", "--data", "latncy"], "E_UNKNOWN_DATA_REF", 1],
    [
      "--source other type",
      ["fetch", "s.miraviz.json", "--source", "latency=logs"],
      "E_SOURCE_TYPE",
      1,
    ],
    [
      "--source unknown source",
      ["fetch", "s.miraviz.json", "--source", "latency=nope"],
      "E_SOURCE_UNKNOWN",
      1,
    ],
    ["--from >= --to", ["fetch", "s.miraviz.json", "--from", "now", "--to", "now-1h"], "E_TIME", 1],
    ["spec missing", ["fetch", "missing.miraviz.json"], "E_FILE_NOT_FOUND", 2],
    ["spec outside cwd", ["fetch", "../x.miraviz.json"], "E_PATH", 2],
    ["spec is a directory", ["fetch", "."], "E_FILE_NOT_FOUND", 2],
    [
      "sources file missing",
      ["fetch", "s.miraviz.json"],
      "E_SOURCES_CONFIG",
      2,
      () => rmSync(join(cwd, "miraviz.sources.json")),
    ],
    [
      "sources file invalid",
      ["fetch", "s.miraviz.json"],
      "E_SOURCES_CONFIG",
      2,
      () => put("miraviz.sources.json", "{"),
    ],
    [
      "spec not JSON",
      ["fetch", "s.miraviz.json"],
      "E_SPEC_PARSE",
      1,
      () => put("s.miraviz.json", "{"),
    ],
    [
      "spec duplicate key",
      ["fetch", "s.miraviz.json"],
      "E_SPEC_PARSE",
      1,
      () => put("s.miraviz.json", '{"version":"1","version":"1"}'),
    ],
    [
      "spec schema",
      ["fetch", "s.miraviz.json"],
      "E_SCHEMA",
      1,
      () => put("s.miraviz.json", spec({ title: "" })),
    ],
    [
      "spec unknown field",
      ["fetch", "s.miraviz.json"],
      "E_UNKNOWN_FIELD",
      1,
      () => put("s.miraviz.json", spec({ extra: 1 })),
    ],
    [
      "spec too large",
      ["fetch", "s.miraviz.json"],
      "E_FILE_TOO_LARGE",
      2 /* parseSpec reports it; contracts §8 exit is 2 */,
      () => put("s.miraviz.json", " ".repeat(300000)),
    ],
    [
      "unknown source in spec",
      ["fetch", "s.miraviz.json"],
      "E_SOURCE_UNKNOWN",
      1,
      () =>
        put(
          "s.miraviz.json",
          spec({ data: { latency: { source: "promm", query: { expr: "up" } } } }),
        ),
    ],
    [
      "query shape",
      ["fetch", "s.miraviz.json"],
      "E_QUERY_SHAPE",
      1,
      () =>
        put("s.miraviz.json", spec({ data: { latency: { source: "prom", query: { nope: 1 } } } })),
    ],
    [
      "time required",
      ["fetch", "s.miraviz.json"],
      "E_TIME",
      1,
      () => {
        const s = spec();
        delete s["time"];
        put("s.miraviz.json", s);
      },
    ],
    [
      "time empty",
      ["fetch", "s.miraviz.json"],
      "E_TIME",
      1,
      () => put("s.miraviz.json", spec({ time: { from: "now", to: "now-1h" } })),
    ],
    [
      "mixed time pair resolves empty",
      ["fetch", "s.miraviz.json"],
      "E_TIME",
      1,
      () => put("s.miraviz.json", spec({ time: { from: "now", to: "2020-01-01T00:00:00Z" } })),
    ],
    [
      "duplicate panel id",
      ["fetch", "s.miraviz.json"],
      "E_DUPLICATE_ID",
      1,
      () => {
        const p = (spec()["panels"] as unknown[])[0];
        put("s.miraviz.json", spec({ panels: [p, p] }));
      },
    ],
    [
      "unknown data ref in a panel",
      ["fetch", "s.miraviz.json"],
      "E_UNKNOWN_DATA_REF",
      1,
      () =>
        put(
          "s.miraviz.json",
          spec({
            panels: [
              {
                id: "p1",
                title: "P",
                intent: "trend",
                data: "latncy",
                chart: "line",
                rationale: "r",
              },
            ],
          }),
        ),
    ],
  ];
  it.each(cases)("%s", async (_n, argv, code, exit, prep) => {
    setup();
    prep?.();
    const r = await exec([...argv, "--json"]);
    expect(r.json.ok).toBe(false);
    expect(diagCodes(r.json)).toContain(code);
    expect(r.code).toBe(exit);
    expect(r.err).toBe("");
    expect(r.calls.reqs).toHaveLength(0);
    expect(existsSync(join(cwd, ".miraviz"))).toBe(false);
  });

  it("human mode prints diagnostics to stderr in the §9 form", async () => {
    setup(spec({ title: "" }));
    const r = await exec(["fetch", "s.miraviz.json"]);
    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toMatch(/^error E_SCHEMA s\.miraviz\.json#\/title: /);
  });

  it("--help prints usage, exit 0", async () => {
    const r = await exec(["fetch", "--help"]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^Usage: miraviz fetch/);
  });
});

describe("fetch: backend errors (exit 4), entries fail independently", () => {
  const codes: FetchErrorCode[] = ["F_AUTH", "F_TIMEOUT", "F_QUERY", "F_UNREACHABLE", "F_LIMIT"];
  it.each(codes)("%s", async (code) => {
    setup();
    const r = await exec(["fetch", "s.miraviz.json", "--json"], {
      h: () => {
        throw new FetchError(code, `prom: ${code} happened`);
      },
    });
    expect(r.code).toBe(4);
    expect(r.json.ok).toBe(false);
    expect(r.json.entries[0]).toMatchObject({
      dataId: "latency",
      ok: false,
      error: { code, severity: "error", pointer: "/data/latency", file: "s.miraviz.json" },
    });
    expect(r.json.entries[0].file).toBeUndefined();
    expect(existsSync(join(cwd, snapFile))).toBe(false);
  });

  it("F_AUTH when a referenced env var is missing (lazy: only the used source)", async () => {
    setup();
    const r = await exec(["fetch", "s.miraviz.json", "--json"], { env: {} });
    expect(r.code).toBe(4);
    expect(r.json.entries[0].error).toMatchObject({
      code: "F_AUTH",
      message: expect.stringContaining("MIRAVIZ_PROM_TOKEN"),
    });
  });

  it("successful entries are still written; a failing one keeps its old snapshot", async () => {
    setup(
      spec({
        data: {
          latency: { source: "prom", query: { expr: "up" } },
          errors: { source: "logs", query: { expr: '{app="x"}' } },
        },
      }),
    );
    put(".miraviz/snapshots/s/errors.json", "OLD");
    const r = await exec(["fetch", "s.miraviz.json", "--json"], {
      h: (req) => {
        if (req.source.name === "logs") throw new FetchError("F_QUERY", "logs: bad query");
        return ok(metric);
      },
    });
    expect(r.code).toBe(4);
    expect(r.json.entries.map((e: any) => [e.dataId, e.ok])).toEqual([
      ["latency", true],
      ["errors", false],
    ]);
    expect(existsSync(join(cwd, snapFile))).toBe(true);
    expect(readFileSync(join(cwd, ".miraviz/snapshots/s/errors.json"), "utf8")).toBe("OLD");
  });

  it("an unexpected connector crash is reported as a backend failure without its text", async () => {
    setup();
    const r = await exec(["fetch", "s.miraviz.json", "--json"], {
      h: () => {
        throw new Error(`boom ${SECRET}`);
      },
    });
    expect(r.code).toBe(4);
    expect(r.out + r.err).not.toContain(SECRET);
  });

  it("human output for a failed entry", async () => {
    setup();
    const r = await exec(["fetch", "s.miraviz.json"], {
      h: () => {
        throw new FetchError("F_TIMEOUT", "prom: no response within 30000 ms");
      },
    });
    expect(r.code).toBe(4);
    expect(r.out).toBe("failed latency: F_TIMEOUT prom: no response within 30000 ms\n");
    expect(r.err).toContain("error F_TIMEOUT s.miraviz.json#/data/latency: ");
  });
});

describe("fetch: write targets and secrets", () => {
  it("a .miraviz symlink leaving cwd → E_PATH (exit 2), no network, nothing written", async () => {
    setup();
    symlinkSync(outside, join(cwd, ".miraviz"));
    const r = await exec(["fetch", "s.miraviz.json", "--json"]);
    expect(r.code).toBe(2);
    expect(diagCodes(r.json)).toContain("E_PATH");
    expect(r.calls.reqs).toHaveLength(0);
    expect(existsSync(join(outside, "snapshots"))).toBe(false);
  });

  it("a snapshot directory symlinked outside → E_PATH too", async () => {
    setup();
    mkdirSync(join(cwd, ".miraviz"));
    symlinkSync(outside, join(cwd, ".miraviz", "snapshots"));
    const r = await exec(["fetch", "s.miraviz.json", "--json"]);
    expect(r.code).toBe(2);
    expect(diagCodes(r.json)).toContain("E_PATH");
    expect(r.calls.reqs).toHaveLength(0);
  });

  it("a spec symlinked outside cwd → E_PATH", async () => {
    setup();
    writeFileSync(join(outside, "o.miraviz.json"), JSON.stringify(spec()));
    symlinkSync(join(outside, "o.miraviz.json"), join(cwd, "link.miraviz.json"));
    const r = await exec(["fetch", "link.miraviz.json", "--json"]);
    expect(r.code).toBe(2);
    expect(diagCodes(r.json)).toContain("E_PATH");
  });

  it("the secret never reaches a snapshot, stdout or stderr (even if a backend error echoes it)", async () => {
    setup();
    const failing = await exec(["fetch", "s.miraviz.json", "--json"], {
      h: () => {
        throw new FetchError("F_QUERY", `prom: rejected token ${SECRET} (Bearer ${SECRET})`);
      },
    });
    expect(failing.out + failing.err).not.toContain(SECRET);
    expect(failing.json.entries[0].error.message).toContain("***");
    const good = await exec(["fetch", "s.miraviz.json", "--json"]);
    expect(good.out + good.err).not.toContain(SECRET);
    expect(readFileSync(join(cwd, snapFile), "utf8")).not.toContain(SECRET);
    expect(readFileSync(join(cwd, snapFile), "utf8")).not.toContain("MIRAVIZ_PROM_TOKEN");
    expect(readFileSync(join(cwd, snapFile), "utf8")).not.toContain("prom.test");
  });
});

describe("fetch -> render: LogQL metric query (D-50, D-86)", () => {
  it("a loki metric snapshot is written, read back and rendered", async () => {
    setup(
      spec({
        data: { vol: { source: "logs", query: { expr: 'sum(count_over_time({a="b"}[1m]))' } } },
        panels: [
          {
            id: "p1",
            title: "Volume",
            intent: "log-volume",
            data: "vol",
            chart: "bar",
            rationale: "r",
          },
        ],
      }),
    );
    const f = await exec(["fetch", "s.miraviz.json", "--json"], { h: () => ok(metric) });
    expect(f.code).toBe(0);
    expect(f.json.entries[0]).toMatchObject({ connector: "loki", kind: "metric", ok: true });
    const snap = await readSnapshot(join(cwd, ".miraviz/snapshots/s/vol.json"), cwd);
    expect(snap.data.kind).toBe("metric");
    const r = await exec(["render", "s.miraviz.json", "--html", "--out", "out", "--json"]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(existsSync(join(cwd, "out"))).toBe(true);
  });
});

describe("fetch: C3b A2-Q03 .miraviz ignore check", () => {
  const hasGit = spawnSync("git", ["--version"]).status === 0;
  it.each([[".miraviz/**"], ["**/.miraviz"], ["**/.miraviz/"], [".miraviz/   "], ["/.miraviz/**"]])(
    "lexical: no warning for %j",
    async (line) => {
      setup();
      put(".gitignore", line + "\n");
      expect((await exec(["fetch", "s.miraviz.json", "--json"])).json.diagnostics).toEqual([]);
    },
  );
  it.each([[".miraviz/\n!.miraviz/"], [".miraviz/\n!/.miraviz/snapshots"], ["  .miraviz/"]])(
    "lexical: warns for %j",
    async (content) => {
      setup();
      put(".gitignore", content + "\n");
      expect(diagCodes((await exec(["fetch", "s.miraviz.json", "--json"])).json)).toEqual([
        "W_SNAPSHOTS_NOT_IGNORED",
      ]);
    },
  );
  it("lexical: a negation before the ignore line does not undo it", async () => {
    setup();
    put(".gitignore", "!.miraviz/keep\n.miraviz/\n");
    expect((await exec(["fetch", "s.miraviz.json", "--json"])).json.diagnostics).toEqual([]);
  });
  it.skipIf(process.platform === "win32")(
    "C3b review Q01: a git planted in cwd never runs, even with . and cwd on PATH",
    async () => {
      setup();
      const planted = join(cwd, "git");
      writeFileSync(planted, '#!/bin/sh\necho ran > "$PWD/planted-ran"\nexit 0\n');
      chmodSync(planted, 0o755);
      const before = process.env["PATH"];
      process.env["PATH"] = [".", cwd, before ?? ""].join(delimiter);
      try {
        const r = await exec(["fetch", "s.miraviz.json", "--json"]);
        expect(existsSync(join(cwd, "planted-ran"))).toBe(false);
        // setup()'s .gitignore ignores .miraviz/: real git (not a work tree here) or the lexical check says so.
        expect(r.json.diagnostics).toEqual([]);
      } finally {
        process.env["PATH"] = before;
      }
    },
  );
  it.runIf(hasGit)(
    "in a git work tree, git decides (.miraviz/* and info/exclude count)",
    async () => {
      setup();
      expect(spawnSync("git", ["init", "-q"], { cwd }).status).toBe(0);
      put(".gitignore", ".miraviz/*\n");
      expect((await exec(["fetch", "s.miraviz.json", "--json"])).json.diagnostics).toEqual([]);
      rmSync(join(cwd, ".gitignore"));
      writeFileSync(join(cwd, ".git", "info", "exclude"), ".miraviz\n");
      expect((await exec(["fetch", "s.miraviz.json", "--json"])).json.diagnostics).toEqual([]);
      writeFileSync(join(cwd, ".git", "info", "exclude"), "");
      put(".gitignore", ".miraviz/*\n!.miraviz/snapshots/\n");
      expect(diagCodes((await exec(["fetch", "s.miraviz.json", "--json"])).json)).toEqual([
        "W_SNAPSHOTS_NOT_IGNORED",
      ]);
    },
  );
});

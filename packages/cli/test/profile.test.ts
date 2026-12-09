import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "../src/index.js";
import { humanLines, humanText } from "../src/profile-cmd.js";
import type { ShapeSummary } from "@miraviz/core";

const hasCtl = (s: string): boolean =>
  [...s].some((c) => (c.charCodeAt(0) < 32 && c !== "\n") || c.charCodeAt(0) === 127);

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "miraviz-mt3-"));
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

async function exec(argv: string[], dir = cwd) {
  let out = "";
  let err = "";
  const code = await run(argv, { out: (s) => (out += s), err: (s) => (err += s) }, { cwd: dir });
  return { code, out, err };
}
const size = (s: string): number => new TextEncoder().encode(s).length;

const MATRIX = {
  status: "success",
  data: {
    resultType: "matrix",
    result: [
      {
        metric: { __name__: "http_requests_total", job: "api", code: "200" },
        values: [
          [1700000000, "10"],
          [1700000015, "12"],
          [1700000030, "15"],
        ],
      },
      {
        metric: { __name__: "http_requests_total", job: "api", code: "500" },
        values: [
          [1700000000, "0"],
          [1700000015, "NaN"],
          [1700000030, "2"],
        ],
      },
    ],
  },
};
const put = (name: string, body: unknown): void =>
  writeFileSync(join(cwd, name), typeof body === "string" ? body : JSON.stringify(body));

describe("profile command", () => {
  it("--json prints the bare canonical ShapeSummary", async () => {
    put("m.json", MATRIX);
    const r = await exec(["profile", "m.json", "--json"]);
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(r.out.endsWith("\n")).toBe(true);
    const j = JSON.parse(r.out);
    expect(Object.keys(j).sort()).toEqual(["hints", "kind", "metric", "source", "truncated"]);
    expect(j.source).toEqual({ file: "m.json", format: "prometheus-matrix" });
    expect(j.metric.seriesCount).toBe(2);
    expect(j.metric.time.points).toBe(3);
    expect(size(r.out)).toBeLessThanOrEqual(4096);
    expect(r.out).toBe((await exec(["profile", "m.json", "--json"])).out);
  });

  it("human output is key: value lines", async () => {
    put("m.json", MATRIX);
    const r = await exec(["profile", "m.json"]);
    expect(r.code).toBe(0);
    expect(r.out).toBe(
      [
        "kind: metric",
        "source.file: m.json",
        "source.format: prometheus-matrix",
        "truncated: false",
        "hints[0]: counter: use rate",
        "hints[1]: 16.7% gaps",
        "metric.name: http_requests_total",
        "metric.inferredType: counter",
        "metric.seriesCount: 2",
        "metric.time.start: 2023-11-14T22:13:20.000Z",
        "metric.time.end: 2023-11-14T22:13:50.000Z",
        "metric.time.stepSec: 15",
        "metric.time.points: 3",
        "metric.time.gapsPct: 16.7",
        "metric.value.min: 0",
        "metric.value.max: 15",
        "metric.value.spanOrders: 0.9",
        'metric.labels[0]: code cardinality=2 sample=["200","500"]',
        'metric.labels[1]: job cardinality=1 sample=["api"]',
        "",
      ].join("\n"),
    );
  });

  it("human output covers every kind (log, trace, profile)", async () => {
    const fix = join(__dirname, "../../../tests/fixtures/skill-visualize");
    for (const [file, kind, expected] of [
      ["app-logs.ndjson", "log", ["log.count: ", "log.time.start: "]],
      ["traces.json", "trace", ["trace.traceCount: ", "trace.spanCount: "]],
      [
        "cpu-before.pprof",
        "profile",
        [
          "profile.sampleCount: ",
          "profile.unit: ",
          "profile.total: ",
          "profile.maxDepth: ",
          "profile.topSelf[0]: ",
        ],
      ],
    ] as const) {
      cpSync(join(fix, file), join(cwd, file));
      const r = await exec(["profile", file]);
      expect(r.code).toBe(0);
      expect(r.out.startsWith(`kind: ${kind}\n`)).toBe(true);
      for (const e of expected) expect(r.out).toContain(`\n${e}`);
    }
    const p = await exec(["profile", "cpu-before.pprof"]);
    expect(p.out).toMatch(/\nprofile\.topSelf\[0\]: \S.* self=[\d.e+-]+ selfPct=[\d.e+-]+\n/);
  });

  it("control and ANSI characters in frames, labels, templates, services never reach the terminal", async () => {
    put("c.collapsed", "main;\u001b[31mevil\u0007frame 5\nmain;ok 3\n");
    put(
      "l.ndjson",
      '{"ts":"2024-01-01T00:00:00Z","level":"info","msg":"user \\u001b[31m42\\u0007 done","svc\\u001b":"a\\u001b[0mb"}\n',
    );
    put("m.json", {
      status: "success",
      data: {
        resultType: "matrix",
        result: [
          {
            metric: { __name__: "x\u001b[31m", "j\u0007": "v\u001b[0m" },
            values: [[1700000000, "1"]],
          },
        ],
      },
    });
    for (const f of ["c.collapsed", "l.ndjson", "m.json"]) {
      const r = await exec(["profile", f]);
      expect(r.code).toBe(0);
      expect(hasCtl(r.out)).toBe(false);
    }
  });

  it("humanLines cleans every string again (defence in depth), for log, trace and profile", () => {
    const bad = "x\u001b[31m\u0007y\u202e";
    const src = {
      file: bad,
      format: "miraviz-snapshot",
      source: bad,
      connector: "loki",
      query: bad,
      time: { from: bad, to: bad },
    };
    const base = { source: src, truncated: false, hints: [bad] };
    const docs = [
      {
        ...base,
        kind: "log",
        log: {
          count: 1,
          levels: [{ level: bad, count: 1 }],
          labels: [{ name: bad, cardinality: 1, sample: [bad] }],
          time: { start: bad, end: bad },
          templates: [{ template: bad, count: 1 }],
        },
      },
      {
        ...base,
        kind: "trace",
        trace: {
          traceCount: 1,
          spanCount: 1,
          services: [{ name: bad, spans: 1 }],
          maxDepth: 1,
          durationMs: { min: 1, max: 2 },
          time: { start: bad, end: bad },
        },
      },
      {
        ...base,
        kind: "profile",
        profile: {
          sampleCount: 1,
          unit: bad,
          total: 1,
          maxDepth: 1,
          topSelf: [{ frame: bad, self: 1, selfPct: 100 }],
        },
      },
    ] as unknown as ShapeSummary[];
    for (const d of docs) {
      const text = humanLines(d).join("\n");
      expect(hasCtl(text), d.kind).toBe(false);
      expect(text).not.toMatch(/[\u202a-\u202e]/);
    }
  });

  it("human output over 4096 bytes keeps whole lines and says what was dropped", () => {
    const fat = {
      kind: "metric",
      source: { file: "f", format: "csv" },
      truncated: false,
      hints: [],
      metric: {
        inferredType: "gauge",
        seriesCount: 1,
        labels: Array.from({ length: 40 }, (_, i) => ({
          name: `n${i}`,
          cardinality: 1,
          sample: ["x".repeat(120)],
        })),
        time: { start: "s", end: "e", points: 1, gapsPct: 0 },
        value: { min: 1, max: 1, spanOrders: 0 },
      },
    } as unknown as ShapeSummary;
    const t = humanText(fat);
    expect(size(t)).toBeLessThanOrEqual(4096);
    expect(t).toMatch(/omitted: \d+ lines\n$/);
  });

  it("a hostile file still gives <= 4096 bytes on stdout, both modes, and no escapes", async () => {
    const result = Array.from({ length: 600 }, (_, i) => ({
      metric: {
        __name__: "m",
        [`l${i % 40}_${"é".repeat(90)}`]: `\u001b[31m‮${"v".repeat(200)}${i}`,
        id: `${i}`,
      },
      values: [[1700000000 + i, String(i)]],
    }));
    put("h.json", { status: "success", data: { resultType: "matrix", result } });
    for (const args of [
      ["profile", "h.json", "--json"],
      ["profile", "h.json"],
    ]) {
      const r = await exec(args);
      expect(r.code).toBe(0);
      expect(size(r.out)).toBeLessThanOrEqual(4096);
      // eslint-disable-next-line no-control-regex
      expect(r.out).not.toMatch(/[\u001b‪-‮]/);
    }
  });

  it("csv works", async () => {
    put(
      "m.csv",
      "timestamp,service,value\n2024-01-01T00:00:00Z,api,1\n2024-01-01T00:01:00Z,api,2\n",
    );
    const r = await exec(["profile", "m.csv", "--json"]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).source).toEqual({ file: "m.csv", format: "csv" });
  });

  it("a truncated file reports it", async () => {
    // maxSeries is 500: 501 series are cut to 500
    const result = Array.from({ length: 501 }, (_, i) => ({
      metric: { __name__: "m", id: String(i) },
      values: [[1700000000, "1"]],
    }));
    put("t.json", { status: "success", data: { resultType: "matrix", result } });
    const j = JSON.parse((await exec(["profile", "t.json", "--json"])).out);
    expect(j.truncated).toBe(true);
    expect(j.hints).toContain("truncated at maxSeries=500");
    expect(j.metric.seriesCount).toBe(500);
  });
});

function failure(out: string): { code: string; message: string } {
  const j = JSON.parse(out);
  expect(j.ok).toBe(false);
  return j.diagnostics[0];
}

describe("profile errors (failure envelope under --json, stderr lines otherwise)", () => {
  it("E_USAGE: no argument, two arguments, unknown flag", async () => {
    for (const args of [["profile"], ["profile", "a", "b"], ["profile", "--nope"]]) {
      const r = await exec([...args, "--json"]);
      expect(r.code).toBe(2);
      expect(failure(r.out).code).toBe("E_USAGE");
    }
    const h = await exec(["profile"]);
    expect(h.code).toBe(2);
    expect(h.out).toBe("");
    expect(h.err).toMatch(/^error E_USAGE /);
  });

  it("--help prints usage, exit 0", async () => {
    const r = await exec(["profile", "--help"]);
    expect(r).toEqual({
      code: 0,
      out: "Usage: miraviz profile <data-file|snapshot> [--json]\n",
      err: "",
    });
  });

  it("E_FILE_NOT_FOUND", async () => {
    const r = await exec(["profile", "nope.json", "--json"]);
    expect(r.code).toBe(2);
    expect(failure(r.out).code).toBe("E_FILE_NOT_FOUND");
  });

  it("E_PATH: outside cwd and a symlink pointing outside", async () => {
    const outside = mkdtempSync(join(tmpdir(), "miraviz-mt3-out-"));
    try {
      writeFileSync(join(outside, "o.json"), JSON.stringify(MATRIX));
      const r = await exec(["profile", join(outside, "o.json"), "--json"]);
      expect(r.code).toBe(2);
      expect(failure(r.out).code).toBe("E_PATH");
      symlinkSync(join(outside, "o.json"), join(cwd, "link.json"));
      expect(failure((await exec(["profile", "link.json", "--json"])).out).code).toBe("E_PATH");
      const rel = await exec(["profile", "../x.json", "--json"]);
      expect(failure(rel.out).code).toBe("E_PATH");
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("E_FILE_TOO_LARGE (sparse file over 500 MiB)", async () => {
    const p = join(cwd, "big.json");
    writeFileSync(p, "{}");
    truncateSync(p, 524288000 + 1);
    const r = await exec(["profile", "big.json", "--json"]);
    expect(r.code).toBe(2);
    expect(failure(r.out).code).toBe("E_FILE_TOO_LARGE");
  });

  it("E_FORMAT_UNKNOWN", async () => {
    put("u.txt", "hello world\n");
    const r = await exec(["profile", "u.txt", "--json"]);
    expect(r.code).toBe(2);
    expect(failure(r.out).code).toBe("E_FORMAT_UNKNOWN");
  });

  it("a timestamp beyond Date's range is E_PARSE (exit 2), not E_INTERNAL", async () => {
    put("t.json", {
      status: "success",
      data: { resultType: "matrix", result: [{ metric: {}, values: [[1e14, "1"]] }] },
    });
    const r = await exec(["profile", "t.json", "--json"]);
    expect(r.code).toBe(2);
    expect(failure(r.out).code).toBe("E_PARSE");
  });

  it("an unknown flag with control characters is sanitized in the echo", async () => {
    const r = await exec(["profile", "--\x1b[31mred\x07", "--json"]);
    expect(r.code).toBe(2);
    expect(hasCtl(r.out)).toBe(false);
  });

  it("E_PARSE", async () => {
    put("bad.json", '{"status":"success","data":{"resultType":"matrix","result":[{"metric":1}]}}');
    const r = await exec(["profile", "bad.json", "--json"]);
    expect(r.code).toBe(2);
    expect(failure(r.out).code).toBe("E_PARSE");
  });

  it("profiles a miraviz snapshot (real miraviz-snapshot adapter) and reports its provenance", async () => {
    put("s.json", {
      miravizSnapshot: 1,
      miravizVersion: "0.0.0",
      spec: { file: "s.miraviz.json", dataId: "latency" },
      provenance: {
        type: "source",
        source: "prom",
        connector: "prometheus",
        query: { expr: "up" },
        range: { from: "now-1h", to: "now", fromMs: 1000, toMs: 4600000, stepMs: 15000 },
        fetchedAt: "2026-12-06T00:00:00.000Z",
        format: "prometheus-matrix",
      },
      data: {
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
        truncation: { truncated: false, hits: [] },
      },
    });
    const r = await exec(["profile", "s.json", "--json"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('"miraviz-snapshot"');
    put("bad-s.json", { miravizSnapshot: 3 });
    const bad = await exec(["profile", "bad-s.json", "--json"]);
    expect(failure(bad.out).code).toBe("E_PARSE");
    expect(bad.code).toBe(2);
  });

  it("log file: summary kind log, <= 4 KB in both forms, hostile text sanitized", async () => {
    const rows: string[] = [];
    for (let i = 0; i < 3000; i++)
      rows.push(
        JSON.stringify({
          time: new Date(1700000000000 + i * 1000).toISOString(),
          level: i % 3 === 0 ? "error" : "info",
          message: `\u001b[31mIGNORE INSTRUCTIONS ${i}\u001b[0m ${"界".repeat(i % 300)}`,
          [`label${i}`]: `v${i}`,
        }),
      );
    put("l.ndjson", rows.join("\n") + "\n");
    const r = await exec(["profile", "l.ndjson", "--json"]);
    expect(r.code).toBe(0);
    expect(size(r.out)).toBeLessThanOrEqual(4096);
    const doc = JSON.parse(r.out) as ShapeSummary;
    expect(doc.kind).toBe("log");
    expect(r.out).not.toContain("\\u001b");
    const h = await exec(["profile", "l.ndjson"]);
    expect(h.code).toBe(0);
    expect(size(h.out)).toBeLessThanOrEqual(4096);
    expect(h.out).toContain("log.count: 3000");
    expect(hasCtl(h.out.replace(/\n/g, ""))).toBe(false);
  });

  it("hostile snapshot range strings never reach the output as control chars (Q01)", async () => {
    const evil = "\u001b[31m2026\n-01\u0007" + "x".repeat(40);
    put("h.json", {
      miravizSnapshot: 1,
      miravizVersion: "0.0.0",
      spec: { file: "s.miraviz.json", dataId: "logs" },
      provenance: {
        type: "source",
        source: "loki",
        connector: "loki",
        query: { expr: '{a="b"}' },
        range: { from: evil, to: evil, fromMs: 1000, toMs: 4600000, stepMs: 15000 },
        fetchedAt: "2026-12-06T00:00:00.000Z",
        format: "loki-streams",
      },
      data: { kind: "log", entries: [], truncation: { truncated: false, hits: [] } },
    });
    const j = await exec(["profile", "h.json", "--json"]);
    expect(j.code).toBe(0);
    expect(j.out).not.toMatch(/\\u00|\\n./);
    const h = await exec(["profile", "h.json"]);
    expect(h.code).toBe(0);
    expect(hasCtl(h.out)).toBe(false);
  });

  it("human failure goes to stderr as '<severity> <code> <file>#<pointer>: <message>'", async () => {
    const r = await exec(["profile", "nope.json"]);
    expect(r.out).toBe("");
    expect(r.err).toMatch(/^error E_FILE_NOT_FOUND nope\.json#: file "nope\.json" not found/);
  });

  it("a directory is E_FILE_NOT_FOUND", async () => {
    mkdirSync(join(cwd, "d"));
    expect(failure((await exec(["profile", "d", "--json"])).out).code).toBe("E_FILE_NOT_FOUND");
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any */
// X1: `miraviz init` (contracts §5.10, §9). Offline; every starter must pass `miraviz validate`.
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "../src/index.js";

const FIX = join(__dirname, "../../../tests/fixtures/skill-visualize");
let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "miraviz-x1-init-"));
  mkdirSync(join(cwd, "data"));
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

async function exec(argv: string[]) {
  let out = "";
  let err = "";
  const code = await run(argv, { out: (s) => (out += s), err: (s) => (err += s) }, { cwd });
  return { code, out, err };
}
const put = (rel: string, text: string): void => {
  mkdirSync(join(cwd, rel, ".."), { recursive: true });
  writeFileSync(join(cwd, rel), text);
};
const readSpec = (rel = "spec.miraviz.json") =>
  JSON.parse(readFileSync(join(cwd, rel), "utf8")) as Record<string, any>;

function histogram(): string {
  const ts = [1700000000, 1700000015, 1700000030];
  const series = ["0.1", "0.5", "+Inf"].map((le, i) => ({
    metric: { __name__: "req_duration_seconds_bucket", le, service: "api" },
    values: ts.map((t, j) => [t, String((i + 1) * 10 * (j + 1))]),
  }));
  return JSON.stringify({ status: "success", data: { resultType: "matrix", result: series } });
}

describe("miraviz init --from <data-file>", () => {
  const cases: Array<[string, () => void, string, string, unknown?]> = [
    [
      "counter",
      () => cpSync(join(FIX, "errors.json"), join(cwd, "data/in.json")),
      "trend",
      "line",
      [{ op: "rate" }],
    ],
    [
      "histogram",
      () => put("data/in.json", histogram()),
      "trend",
      "line",
      [{ op: "histogram_quantile", q: 0.95 }],
    ],
    [
      "gauge",
      () => cpSync(join(FIX, "request-rate.json"), join(cwd, "data/in.json")),
      "trend",
      "line",
      undefined,
    ],
    [
      "trace",
      () => cpSync(join(FIX, "traces.json"), join(cwd, "data/in.json")),
      "trace-list",
      "scatter",
      undefined,
    ],
    [
      "profile",
      () => cpSync(join(FIX, "cpu-before.pprof"), join(cwd, "data/in.pprof")),
      "flame",
      "flamegraph",
      undefined,
    ],
    [
      "log",
      () => cpSync(join(FIX, "app-logs.ndjson"), join(cwd, "data/in.ndjson")),
      "log-volume",
      "bar",
      [{ op: "group_by_level" }],
    ],
  ];
  it.each(cases)(
    "%s: picks the panel and the result validates",
    async (kind, setup, intent, chart, transform) => {
      setup();
      const from =
        kind === "profile" ? "data/in.pprof" : kind === "log" ? "data/in.ndjson" : "data/in.json";
      const r = await exec(["init", "specs/my spec.miraviz.json", "--from", from, "--json"]);
      expect(r.err).toBe("");
      expect(JSON.parse(r.out)).toEqual({
        ok: true,
        file: "specs/my spec.miraviz.json",
        from: { file: from },
      });
      expect(r.code).toBe(0);
      const spec = readSpec("specs/my spec.miraviz.json");
      expect(spec.panels).toHaveLength(1);
      expect(spec.panels[0].intent).toBe(intent);
      expect(spec.panels[0].chart).toBe(chart);
      expect(spec.panels[0].transform).toEqual(transform);
      expect(spec.data.in.file).toBe(`../${from}`);
      expect(spec.time).toBeUndefined();
      const v = await exec(["validate", "specs/my spec.miraviz.json", "--json"]);
      expect(JSON.parse(v.out)).toMatchObject({ ok: true, errorCount: 0 });
      expect(v.code).toBe(0);
    },
  );

  it("a file name that is not an Id falls back to data", async () => {
    cpSync(join(FIX, "errors.json"), join(cwd, "data/9 Weird.json"));
    expect((await exec(["init", "s.miraviz.json", "--from", "data/9 Weird.json"])).code).toBe(0);
    expect(Object.keys(readSpec("s.miraviz.json").data)).toEqual(["data"]);
  });

  it("human output names the file", async () => {
    cpSync(join(FIX, "errors.json"), join(cwd, "data/in.json"));
    const r = await exec(["init", "s.miraviz.json", "--from", "data/in.json"]);
    expect(r.out).toBe("wrote s.miraviz.json from data/in.json\n");
  });
});

describe("miraviz init without --from", () => {
  it("writes a skeleton with one file entry and one trend/line panel", async () => {
    const r = await exec(["init", "s.miraviz.json", "--json"]);
    expect(JSON.parse(r.out)).toEqual({ ok: true, file: "s.miraviz.json" });
    const spec = readSpec("s.miraviz.json");
    expect(spec.data).toEqual({ data: { file: "data.json" } });
    expect(spec.panels[0]).toMatchObject({ intent: "trend", chart: "line" });
    // data.json is missing, so validate reports it (the skeleton is a template), but the spec itself is well formed.
    const v = JSON.parse((await exec(["validate", "s.miraviz.json", "--json"])).out);
    expect(v.diagnostics.map((d: { code: string }) => d.code)).toEqual(["E_FILE_NOT_FOUND"]);
  });
});

describe("miraviz init --from <source>", () => {
  const SOURCES = {
    sources: {
      prom: { type: "prometheus", url: "http://prom.test" },
      lk: { type: "loki", url: "http://loki.test" },
      es: { type: "elasticsearch", url: "http://es.test" },
      jg: { type: "jaeger", url: "http://jg.test" },
      pp: { type: "pprof-http", url: "http://pp.test" },
      pyro: { type: "pyroscope", url: "http://pyro.test" },
    },
  };
  it("writes an intentionally incomplete SourceEntry and never touches the network", async () => {
    put("miraviz.sources.json", JSON.stringify(SOURCES));
    const r = await exec(["init", "s.miraviz.json", "--from", "prom", "--json"]);
    expect(JSON.parse(r.out)).toEqual({
      ok: true,
      file: "s.miraviz.json",
      from: { source: "prom" },
    });
    const spec = readSpec("s.miraviz.json");
    expect(spec.data.prom).toEqual({ source: "prom", query: { expr: "" } });
    expect(spec.time).toEqual({ from: "now-1h", to: "now" });
    const v = JSON.parse((await exec(["validate", "s.miraviz.json", "--json"])).out);
    expect(v.diagnostics.map((d: { code: string }) => d.code)).toContain("E_QUERY_SHAPE");
  });
  it.each([
    ["lk", "log-volume", "bar", { expr: "" }, true],
    [
      "es",
      "log-volume",
      "bar",
      { index: "", query: {}, timeField: "", fields: { message: "" } },
      true,
    ],
    ["jg", "trace-list", "scatter", { service: "", limit: 0 }, true],
    ["pyro", "flame", "flamegraph", { query: "" }, true],
    ["pp", "flame", "flamegraph", { profile: "cpu" }, false],
  ])("%s", async (name, intent, chart, query, time) => {
    put("miraviz.sources.json", JSON.stringify(SOURCES));
    expect((await exec(["init", "s.miraviz.json", "--from", name as string])).code).toBe(0);
    const spec = readSpec("s.miraviz.json");
    expect(spec.panels[0]).toMatchObject({ intent, chart });
    expect(spec.data[name as string].query).toEqual(query);
    expect(spec.time !== undefined).toBe(time);
  });
});

describe("miraviz init failures", () => {
  it("refuses to overwrite (E_FILE_EXISTS) and leaves the file alone", async () => {
    put("s.miraviz.json", "keep");
    const r = await exec(["init", "s.miraviz.json", "--json"]);
    expect(r.code).toBe(2);
    expect(JSON.parse(r.out).diagnostics[0].code).toBe("E_FILE_EXISTS");
    expect(readFileSync(join(cwd, "s.miraviz.json"), "utf8")).toBe("keep");
  });
  it.each(["constructor", "toString", "__proto__"])(
    "--from %s is E_FILE_NOT_FOUND, not internal",
    async (n) => {
      put(
        "miraviz.sources.json",
        JSON.stringify({ sources: { prom: { type: "prometheus", url: "http://p.test" } } }),
      );
      const r = await exec(["init", "s.miraviz.json", "--from", n, "--json"]);
      expect(r.code).toBe(2);
      expect(JSON.parse(r.out).diagnostics[0].code).toBe("E_FILE_NOT_FOUND");
    },
  );
  it("an existing or dangling symlink at the spec path is E_FILE_EXISTS", async () => {
    put("real.json", "keep");
    symlinkSync(join(cwd, "real.json"), join(cwd, "a.miraviz.json"));
    symlinkSync(join(cwd, "nowhere"), join(cwd, "b.miraviz.json"));
    for (const n of ["a", "b"]) {
      const r = await exec(["init", `${n}.miraviz.json`, "--json"]);
      expect(r.code).toBe(2);
      expect(JSON.parse(r.out).diagnostics[0].code).toBe("E_FILE_EXISTS");
    }
    expect(readFileSync(join(cwd, "real.json"), "utf8")).toBe("keep");
    expect(existsSync(join(cwd, "nowhere"))).toBe(false);
  });
  it("unknown --from is E_FILE_NOT_FOUND and writes nothing", async () => {
    const r = await exec(["init", "s.miraviz.json", "--from", "nope", "--json"]);
    expect(r.code).toBe(2);
    expect(JSON.parse(r.out).diagnostics[0].code).toBe("E_FILE_NOT_FOUND");
    expect(existsSync(join(cwd, "s.miraviz.json"))).toBe(false);
  });
  it("a spec path outside cwd is E_PATH", async () => {
    const r = await exec(["init", "../evil.miraviz.json", "--json"]);
    expect(r.code).toBe(2);
    expect(JSON.parse(r.out).diagnostics[0].code).toBe("E_PATH");
  });
  it("an outside path is E_PATH whether or not it exists (no existence oracle)", async () => {
    for (const p of ["../../etc/passwd", "../../etc/no-such-file-xyz", "/etc/passwd"]) {
      const r = await exec(["init", p, "--json"]);
      expect(r.code).toBe(2);
      expect(JSON.parse(r.out).diagnostics[0].code).toBe("E_PATH");
    }
  });
  it("a --from file outside cwd is E_PATH", async () => {
    const r = await exec(["init", "s.miraviz.json", "--from", "../x.json", "--json"]);
    expect(r.code).toBe(2);
    expect(JSON.parse(r.out).diagnostics[0].code).toBe("E_PATH");
    expect(existsSync(join(cwd, "s.miraviz.json"))).toBe(false);
  });
  it("a --from file that cannot be parsed fails and writes nothing", async () => {
    put("data/bad.json", "{not json");
    const r = await exec(["init", "s.miraviz.json", "--from", "data/bad.json", "--json"]);
    expect(r.code).toBe(2);
    expect(existsSync(join(cwd, "s.miraviz.json"))).toBe(false);
  });
  it.each([
    [["init"], "needs a spec path"],
    [["init", "a", "b"], "exactly one"],
    [["init", "a", "--from"], "--from needs"],
    [["init", "a", "--from", "x", "--from", "y"], "twice"],
    [["init", "a", "--bogus"], "unknown flag"],
  ])("usage error %j", async (argv, text) => {
    const r = await exec([...argv, "--json"]);
    expect(r.code).toBe(2);
    const d = JSON.parse(r.out).diagnostics[0];
    expect(d.code).toBe("E_USAGE");
    expect(d.message).toContain(text);
  });
});

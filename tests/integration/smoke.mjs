// Smoke tests: query every backend's read API and assert the seeded data (seed/common.mjs) comes back.
// Usage: node smoke.mjs <metrics|logs|logs-compat|traces|profiles>   (runs on the compose network)
import { gunzipSync } from "node:zlib";
import {
  ANCHOR_S,
  N_STEPS,
  STEP_S,
  WINDOW_S,
  N_LOGS,
  NEEDLE,
  N_TRACES,
  BIG_TRACE_INDEX,
  BIG_TRACE_SPANS,
  PROFILE_APP,
  PROFILE_COUNT,
  PROFILE_SAMPLE_TOTAL,
  PROFILE_STACKS,
  buildMetrics,
  buildLogs,
  logCounts,
  buildTraces,
  http,
} from "./seed/common.mjs";

const profile = process.argv[2];
const results = [];
const eq = (actual, expected, what) => {
  if (actual !== expected) throw new Error(`${what}: expected ${expected}, got ${actual}`);
};
const get = async (url, headers) => (await http("GET", url, { headers })).json();

async function check(name, fn, { retryMs = 90000 } = {}) {
  const t0 = Date.now();
  for (;;) {
    try {
      const detail = await fn();
      results.push({ name, ok: true });
      console.log(`PASS ${name}${detail ? ` - ${detail}` : ""}`);
      return;
    } catch (e) {
      if (Date.now() - t0 > retryMs) {
        results.push({ name, ok: false });
        console.log(`FAIL ${name} - ${String(e.message).slice(0, 400)}`);
        return;
      }
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

// ------------------------------------------------------------------ metrics
async function metrics() {
  const series = buildMetrics();
  const want = (name, labels) =>
    series.find(
      (s) =>
        s.labels.__name__ === name && Object.entries(labels).every(([k, v]) => s.labels[k] === v),
    );
  const counter = want("http_requests_total", { service: "svc-03", code: "200" });
  const gauge = want("app_queue_depth", { service: "svc-07" });
  const bucket = want("http_request_duration_seconds_bucket", { service: "svc-05", le: "0.1" });
  for (const [name, base] of [
    ["prometheus", "http://prometheus:9090"],
    ["victoriametrics", "http://victoriametrics:8428"],
  ]) {
    const range = async (q) => {
      const p = new URLSearchParams({
        query: q,
        start: ANCHOR_S - (N_STEPS - 1) * STEP_S,
        end: ANCHOR_S,
        step: STEP_S,
      });
      const r = await get(`${base}/api/v1/query_range?${p}`);
      eq(r.status, "success", "status");
      return r.data.result;
    };
    await check(`${name} query_range counter (http_requests_total)`, async () => {
      const res = await range('http_requests_total{service="svc-03",code="200"}');
      eq(res.length, 1, "series");
      eq(res[0].values.length, N_STEPS, "samples");
      eq(Number(res[0].values.at(-1)[1]), counter.values.at(-1), "last value");
      eq(Number(res[0].values[0][1]), counter.values[0], "first value");
      return `${res[0].values.length} samples, last=${counter.values.at(-1)}`;
    });
    await check(`${name} query_range gauge (app_queue_depth)`, async () => {
      const res = await range('app_queue_depth{service="svc-07"}');
      eq(res.length, 1, "series");
      eq(Number(res[0].values[100][1]), gauge.values[100], "value[100]");
      return `value[100]=${gauge.values[100]}`;
    });
    await check(`${name} histogram bucket (le=0.1)`, async () => {
      const res = await range('http_request_duration_seconds_bucket{service="svc-05",le="0.1"}');
      eq(res.length, 1, "series");
      eq(Number(res[0].values.at(-1)[1]), bucket.values.at(-1), "last value");
      return `last=${bucket.values.at(-1)}`;
    });
    await check(`${name} series count (12 services)`, async () => {
      const res = await range("count by (service) (http_requests_total)");
      eq(res.length, 12, "services");
      return "12 services";
    });
  }
}

// ------------------------------------------------------------------ logs
async function logs() {
  const total = N_LOGS;
  const counts = logCounts();
  const startNs = BigInt(ANCHOR_S - WINDOW_S - 60) * 1000000000n;
  const endNs = BigInt(ANCHOR_S + 60) * 1000000000n;
  const lines = buildLogs();
  const needleLine = lines.find((l) => l.message.includes(NEEDLE));
  const hit = async (host, name) => {
    const base = host;
    const count = async (body) =>
      (
        await http("POST", `${base}/miraviz-logs/_count`, {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        })
      ).json().count;
    await check(`${name} count total + level=error`, async () => {
      eq(await count({ query: { match_all: {} } }), total, "total");
      eq(await count({ query: { term: { level: "error" } } }), counts.error, "errors");
      return `total=${total} error=${counts.error}`;
    });
    await check(`${name} search needle`, async () => {
      const r = (
        await http("POST", `${base}/miraviz-logs/_search`, {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query: { match_phrase: { message: NEEDLE } }, size: 5 }),
        })
      ).json();
      eq(r.hits.hits.length, 1, "hits");
      eq(r.hits.hits[0]._source.service, needleLine.service, "service");
      return `service=${needleLine.service}`;
    });
  };
  if (profile === "logs") {
    const lokiBase = "http://loki:3100";
    await check("loki instant count_over_time total + level=error", async () => {
      const q = async (expr) => {
        const p = new URLSearchParams({ query: expr, time: String(ANCHOR_S + 1) });
        return Number((await get(`${lokiBase}/loki/api/v1/query?${p}`)).data.result[0].value[1]);
      };
      eq(await q('sum(count_over_time({service=~".+"}[7h]))'), total, "total");
      eq(await q('sum(count_over_time({level="error"}[7h]))'), counts.error, "errors");
      return `total=${total} error=${counts.error}`;
    });
    await check("loki query_range needle", async () => {
      const p = new URLSearchParams({
        query: `{service=~".+"} |= "${NEEDLE}"`,
        start: String(startNs),
        end: String(endNs),
        limit: "10",
      });
      const r = await get(`${lokiBase}/loki/api/v1/query_range?${p}`);
      const entries = r.data.result.flatMap((s) => s.values);
      eq(entries.length, 1, "entries");
      eq(r.data.result[0].stream.service, needleLine.service, "service");
      return `service=${needleLine.service}`;
    });
    const vl = "http://victorialogs:9428";
    const vlq = async (q) => {
      const body = new URLSearchParams({
        query: q,
        start: String(ANCHOR_S - WINDOW_S - 60),
        end: String(ANCHOR_S + 60),
      });
      const r = await http("POST", `${vl}/select/logsql/query`, {
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
      });
      return r.text
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l));
    };
    await check("victorialogs stats count total + level=error", async () => {
      eq(Number((await vlq("* | stats count() c"))[0].c), total, "total");
      eq(Number((await vlq("level:=error | stats count() c"))[0].c), counts.error, "errors");
      return `total=${total} error=${counts.error}`;
    });
    await check("victorialogs search needle", async () => {
      const rows = await vlq(`"${NEEDLE}"`);
      eq(rows.length, 1, "rows");
      eq(rows[0].service, needleLine.service, "service");
      return `service=${needleLine.service}`;
    });
    await hit("http://elasticsearch:9200", "elasticsearch-9");
    await hit("http://opensearch:9200", "opensearch-3");
  } else {
    await hit("http://elasticsearch8:9200", "elasticsearch-8");
    await hit("http://opensearch2:9200", "opensearch-2");
  }
}

// ------------------------------------------------------------------ traces
function otlpSpanCount(t) {
  let n = 0;
  for (const rs of t.batches || t.resourceSpans || [])
    for (const ss of rs.scopeSpans || rs.instrumentationLibrarySpans || [])
      n += (ss.spans || []).length;
  return n;
}
async function traces() {
  const ts = buildTraces();
  const big = ts[BIG_TRACE_INDEX];
  const startUs = (ANCHOR_S - 3600) * 1e6;
  const endUs = (ANCHOR_S + 600) * 1e6;
  const errorTraces = ts.filter((t) => t.spans.some((s) => s.error)).length;
  const d07 = {};
  for (const [name, base, key] of [
    ["jaeger", "http://jaeger:16686/api", "jaeger"],
    ["victoriatraces (Jaeger API)", "http://victoriatraces:10428/select/jaeger/api", "vt"],
  ]) {
    d07[key] = { search: false, byId: false };
    await check(`${name} search by service`, async () => {
      const p = new URLSearchParams({
        service: "svc-00",
        start: startUs,
        end: endUs,
        limit: "100",
      });
      const r = await get(`${base}/traces?${p}`);
      eq(r.data.length, N_TRACES, "traces");
      d07[key].search = true;
      return `${r.data.length} traces`;
    });
    await check(`${name} trace by id (1000-span trace)`, async () => {
      const r = await get(`${base}/traces/${big.traceId}`);
      eq(r.data.length, 1, "traces");
      eq(r.data[0].spans.length, BIG_TRACE_SPANS, "spans");
      d07[key].byId = true;
      return `${r.data[0].spans.length} spans`;
    });
    await check(`${name} services list`, async () => {
      const r = await get(`${base}/services`);
      if (!r.data.includes("svc-00"))
        throw new Error(`svc-00 missing in ${JSON.stringify(r.data)}`);
      return `${r.data.length} services`;
    });
  }
  const cur = "http://jaeger-current:16686/api/v3";
  await check("jaeger 2.23 /api/v3 services + trace by id (1000-span trace)", async () => {
    const svc = await get(`${cur}/services`);
    if (!svc.services.includes("svc-00"))
      throw new Error(`svc-00 missing in ${JSON.stringify(svc)}`);
    const r = await get(`${cur}/traces/${big.traceId}`);
    eq(otlpSpanCount(r.result || r), BIG_TRACE_SPANS, "spans");
    return `${BIG_TRACE_SPANS} spans`;
  });
  const tempo = "http://tempo:3200";
  await check("tempo trace by id (1000-span trace)", async () => {
    const r = await get(`${tempo}/api/traces/${big.traceId}`, { Accept: "application/json" });
    eq(otlpSpanCount(r.trace || r), BIG_TRACE_SPANS, "spans");
    return `${BIG_TRACE_SPANS} spans`;
  });
  await check("tempo TraceQL search (service)", async () => {
    const p = new URLSearchParams({
      q: '{ resource.service.name = "svc-00" }',
      limit: "100",
      start: ANCHOR_S - 3600,
      end: ANCHOR_S + 600,
    });
    const r = await get(`${tempo}/api/search?${p}`);
    eq(r.traces.length, N_TRACES, "traces");
    return `${r.traces.length} traces`;
  });
  await check("tempo TraceQL search (status = error)", async () => {
    const p = new URLSearchParams({
      q: "{ status = error }",
      limit: "100",
      start: ANCHOR_S - 3600,
      end: ANCHOR_S + 600,
    });
    const r = await get(`${tempo}/api/search?${p}`);
    eq(r.traces.length, errorTraces, "traces");
    return `${r.traces.length} error traces`;
  });
  const zipkin = "http://zipkin:9411/api/v2";
  await check("zipkin trace by id (1000-span trace)", async () => {
    const r = await get(`${zipkin}/trace/${big.traceId}`);
    eq(r.length, BIG_TRACE_SPANS, "spans");
    return `${r.length} spans`;
  });
  await check("zipkin search by serviceName", async () => {
    const p = new URLSearchParams({ serviceName: "svc-00", limit: "100", lookback: "7200000" });
    const r = await get(`${zipkin}/traces?${p}`);
    eq(r.length, N_TRACES, "traces");
    return `${r.length} traces`;
  });
  const ok = (x) => (x ? "OK" : "FAIL");
  console.log(
    `D-07 RESULT: VictoriaTraces Jaeger API search=${ok(d07.vt.search)} trace-by-id=${ok(d07.vt.byId)}` +
      ` (jaeger: search=${ok(d07.jaeger.search)} trace-by-id=${ok(d07.jaeger.byId)})`,
  );
}

// ------------------------------------------------------------------ profiles
async function profiles() {
  await check("pyroscope render (flamegraph)", async () => {
    const p = new URLSearchParams({
      query: `process_cpu:cpu:nanoseconds:cpu:nanoseconds{service_name="${PROFILE_APP}"}`,
      from: String(ANCHOR_S - 3600),
      until: String(ANCHOR_S + 60),
      format: "json",
    });
    const r = await get(`http://pyroscope:4040/pyroscope/render?${p}`);
    const names = r.flamebearer.names;
    for (const n of ["main.fib", "main.handleRequest", "crypto/sha256.block"])
      if (!names.includes(n)) throw new Error(`${n} missing from flamegraph names`);
    // 100 Hz CPU profile: total = profiles x samples x 10 ms (in ns). Pyroscope ingests asynchronously, so retry.
    eq(r.flamebearer.numTicks, PROFILE_COUNT * PROFILE_SAMPLE_TOTAL * 10_000_000, "numTicks");
    const fibTotal = PROFILE_STACKS.find(([f]) => f.at(-1) === "main.fib")[1];
    const lvl = r.flamebearer.levels.flatMap((l) => {
      const out = [];
      for (let i = 0; i < l.length; i += 4) out.push([l[i + 1], r.flamebearer.names[l[i + 3]]]);
      return out;
    });
    eq(
      lvl.find(([, n]) => n === "main.fib")[0],
      PROFILE_COUNT * fibTotal * 10_000_000,
      "main.fib total",
    );
    return `${names.length} frames, numTicks=${r.flamebearer.numTicks}`;
  });
  await check("pprof-app /debug/pprof/profile (CPU, 2s)", async () => {
    const res = await fetch("http://pprof-app:6060/debug/pprof/profile?seconds=2");
    const buf = Buffer.from(await res.arrayBuffer());
    eq(buf[0] === 0x1f && buf[1] === 0x8b, true, "gzip magic");
    const raw = gunzipSync(buf).toString("latin1");
    if (!raw.includes("main.fib")) throw new Error("main.fib not in CPU profile");
    return `${buf.length} bytes gzip, contains main.fib`;
  });
  await check("pprof-app /debug/pprof/heap", async () => {
    const res = await fetch("http://pprof-app:6060/debug/pprof/heap");
    const buf = Buffer.from(await res.arrayBuffer());
    eq(buf[0] === 0x1f && buf[1] === 0x8b, true, "gzip magic");
    return `${buf.length} bytes gzip`;
  });
}

const runners = { metrics, logs, "logs-compat": logs, traces, profiles };
if (!runners[profile]) {
  console.error("usage: smoke.mjs <metrics|logs|logs-compat|traces|profiles>");
  process.exit(2);
}
await runners[profile]();
const failed = results.filter((r) => !r.ok).length;
console.log(
  `SMOKE ${profile}: ${results.length - failed}/${results.length} passed${failed ? `, ${failed} FAILED` : ""}`,
);
process.exit(failed ? 1 : 0);

// Shared, deterministic data model for the miraviz integration seeders and smoke tests.
// Everything here is a pure function of (SEED, ANCHOR). Same anchor => byte-identical data.
// ANCHOR = IT_ANCHOR (unix seconds, written by `scripts/it.sh seed`), floored to the 30 s step.

export const SEED = 20260101;
export const STEP_S = 30;
export const WINDOW_S = 6 * 3600;
export const N_STEPS = WINDOW_S / STEP_S; // 720 samples per series

const anchorEnv = Number(process.env.IT_ANCHOR || 0);
export const ANCHOR_S = Math.floor((anchorEnv || Date.now() / 1000) / STEP_S) * STEP_S;
export const ANCHOR_MS = ANCHOR_S * 1000;
/** All data ends at the anchor: tests must evaluate "now" queries at this time (unix seconds), not at wall-clock now. */
export const evalTime = () => ANCHOR_S;

export const SERVICES = Array.from({ length: 12 }, (_, i) => `svc-${String(i).padStart(2, "0")}`);
export const CODES = ["200", "404", "500"];
export const BUCKETS = ["0.005", "0.01", "0.025", "0.05", "0.1", "0.25", "0.5", "1", "+Inf"];
const BUCKET_UPPER = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, Infinity];

export function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const hex = (rnd, n) =>
  Array.from({ length: n }, () => Math.floor(rnd() * 16).toString(16)).join("");

export async function http(method, url, { headers = {}, body, expect } = {}) {
  const res = await fetch(url, { method, headers, body });
  const text = await res.text();
  if (!res.ok && expect !== "any")
    throw new Error(`${method} ${url} -> ${res.status}: ${text.slice(0, 300)}`);
  return { status: res.status, text, json: () => JSON.parse(text) };
}

// ---------------------------------------------------------------- metrics
// Timestamp of sample i (0..719), oldest first: ANCHOR_MS - (719 - i) * 30000.
export const sampleTs = (i) => ANCHOR_MS - (N_STEPS - 1 - i) * STEP_S * 1000;

/** Returns [{labels:{__name__,...}, values:number[720]}], fully deterministic. */
export function buildMetrics() {
  const series = [];
  SERVICES.forEach((svc, s) => {
    // counter: per-step increment = round(rate * wave * noise); cumulative sum.
    CODES.forEach((code, c) => {
      const rnd = mulberry32(SEED + s * 100 + c);
      const rate = (code === "200" ? 20 : code === "404" ? 2 : 1) * (1 + s * 0.25); // per step
      let cum = 0;
      const values = [];
      for (let i = 0; i < N_STEPS; i++) {
        cum += Math.round(rate * (1 + 0.4 * Math.sin(i / 20 + s)) * (0.8 + 0.4 * rnd()));
        values.push(cum);
      }
      series.push({ labels: { __name__: "http_requests_total", service: svc, code }, values });
    });
    // histogram: cumulative buckets over a per-step number of observations.
    {
      const rnd = mulberry32(SEED + 5000 + s);
      const counts = new Array(BUCKETS.length).fill(0);
      let sum = 0;
      const bv = BUCKETS.map(() => []);
      const sv = [];
      const cv = [];
      for (let i = 0; i < N_STEPS; i++) {
        const n = 10 + Math.floor(rnd() * 20);
        for (let k = 0; k < n; k++) {
          // lognormal-ish latency; services get slower with index.
          const d = 0.01 * (1 + s * 0.3) * Math.exp((rnd() + rnd() + rnd() - 1.5) * 2);
          sum += d;
          BUCKET_UPPER.forEach((ub, b) => {
            if (d <= ub) counts[b]++;
          });
        }
        BUCKETS.forEach((_, b) => bv[b].push(counts[b]));
        sv.push(Math.round(sum * 1e6) / 1e6);
        cv.push(counts[BUCKETS.length - 1]);
      }
      BUCKETS.forEach((le, b) =>
        series.push({
          labels: { __name__: "http_request_duration_seconds_bucket", service: svc, le },
          values: bv[b],
        }),
      );
      series.push({
        labels: { __name__: "http_request_duration_seconds_sum", service: svc },
        values: sv,
      });
      series.push({
        labels: { __name__: "http_request_duration_seconds_count", service: svc },
        values: cv,
      });
    }
    // gauge: queue depth, sine + noise, integer.
    {
      const rnd = mulberry32(SEED + 9000 + s);
      const values = [];
      for (let i = 0; i < N_STEPS; i++)
        values.push(Math.round(50 + 30 * Math.sin(i / 40 + s) + 10 * rnd()));
      series.push({ labels: { __name__: "app_queue_depth", service: svc }, values });
    }
  });
  return series;
}

// ---------------------------------------------------------------- logs
export const N_LOGS = 20000;
export const LOG_SPACING_MS = (WINDOW_S * 1000) / N_LOGS; // 1080 ms
export const LEVELS = ["debug", "info", "warn", "error"];
const LEVEL_CUM = [0.2, 0.8, 0.95, 1.0]; // 20% debug, 60% info, 15% warn, 5% error
const PATHS = [
  "/api/orders",
  "/api/users",
  "/api/cart",
  "/api/search",
  "/healthz",
  "/api/payments",
];
const MSGS = {
  debug: (p, ms) => `cache lookup path=${p} took ${ms}ms`,
  info: (p, ms) => `GET ${p} 200 ${ms}ms`,
  warn: (p, ms) => `slow request path=${p} took ${ms}ms`,
  error: (p, ms) => `upstream failure path=${p} status=500 after ${ms}ms`,
};
export const NEEDLE_IDX = 12345;
export const NEEDLE = "needle-12345-deadbeef";

/** Log line i: ts = ANCHOR_MS - WINDOW - ... + i*1080ms; oldest first, strictly increasing. */
export function buildLogs() {
  const rnd = mulberry32(SEED + 777);
  const out = [];
  const startMs = ANCHOR_MS - WINDOW_S * 1000;
  for (let i = 0; i < N_LOGS; i++) {
    const r = rnd();
    const level = LEVELS[LEVEL_CUM.findIndex((c) => r < c)];
    const service = SERVICES[Math.floor(rnd() * SERVICES.length)];
    const p = PATHS[Math.floor(rnd() * PATHS.length)];
    const ms = 1 + Math.floor(rnd() * 500);
    let message = MSGS[level](p, ms);
    if (i === NEEDLE_IDX) message = `${message} ${NEEDLE}`;
    out.push({ ts: startMs + i * LOG_SPACING_MS, service, level, message });
  }
  return out;
}
export function logCounts(lines = buildLogs()) {
  const byLevel = {};
  for (const l of lines) byLevel[l.level] = (byLevel[l.level] || 0) + 1;
  return byLevel;
}

// ---------------------------------------------------------------- traces
export const N_TRACES = 50;
export const BIG_TRACE_INDEX = 0;
export const BIG_TRACE_SPANS = 1000;
export const TRACE_SERVICES = SERVICES.slice(0, 6);
const OPS = [
  "GET /checkout",
  "db.query",
  "cache.get",
  "http.client",
  "render",
  "auth.verify",
  "queue.publish",
];

/**
 * 50 traces. Trace i starts at ANCHOR - 10 min + i * 10 s (kept recent: Tempo only searches fresh spans, see README).
 * Trace 0 has 1000 spans (duration 900 ms); others 4..24 spans. Times are integer microseconds.
 * Every 10th trace (i % 10 == 7) has an error span. Returns [{traceId, spans:[...]}].
 */
export function buildTraces() {
  const rnd = mulberry32(SEED + 31337);
  const traces = [];
  for (let t = 0; t < N_TRACES; t++) {
    const n = t === BIG_TRACE_INDEX ? BIG_TRACE_SPANS : 4 + Math.floor(rnd() * 21);
    const traceId = hex(rnd, 32);
    const startUs = (ANCHOR_S - 600 + t * 10) * 1e6;
    const rootDur = t === BIG_TRACE_INDEX ? 900000 : 20000 + Math.floor(rnd() * 480000);
    const spans = [];
    for (let k = 0; k < n; k++) {
      let parent = -1;
      let start = startUs;
      let dur = rootDur;
      let depth = 0;
      if (k > 0) {
        // choose a parent that is not too deep and not too crowded
        do {
          parent = Math.floor(rnd() * k);
        } while (spans[parent].depth >= 6 || spans[parent].children >= 12);
        const p = spans[parent];
        dur = Math.max(10, Math.floor(p.dur * (0.1 + rnd() * 0.5)));
        start = p.start + Math.floor(rnd() * (p.dur - dur));
        depth = p.depth + 1;
        p.children++;
      }
      const service =
        k === 0 ? TRACE_SERVICES[0] : TRACE_SERVICES[Math.floor(rnd() * TRACE_SERVICES.length)];
      spans.push({
        spanId: hex(rnd, 16),
        parent,
        parentSpanId: parent >= 0 ? spans[parent].spanId : "",
        name: k === 0 ? "GET /checkout" : OPS[1 + Math.floor(rnd() * (OPS.length - 1))],
        service,
        start,
        dur,
        depth,
        children: 0,
        error: t % 10 === 7 && k === 1,
        status: k === 0 ? 200 : 0,
      });
    }
    traces.push({ traceId, spans });
  }
  return traces;
}

export function otlpPayload(trace) {
  const byService = new Map();
  for (const s of trace.spans) {
    if (!byService.has(s.service)) byService.set(s.service, []);
    byService.get(s.service).push({
      traceId: trace.traceId,
      spanId: s.spanId,
      ...(s.parentSpanId ? { parentSpanId: s.parentSpanId } : {}),
      name: s.name,
      kind: s.parent < 0 ? 2 : 1,
      startTimeUnixNano: String(BigInt(s.start) * 1000n),
      endTimeUnixNano: String(BigInt(s.start + s.dur) * 1000n),
      attributes: [
        { key: "it.depth", value: { intValue: String(s.depth) } },
        ...(s.status ? [{ key: "http.status_code", value: { intValue: String(s.status) } }] : []),
      ],
      status: s.error ? { code: 2, message: "synthetic error" } : { code: 1 },
    });
  }
  return {
    resourceSpans: [...byService].map(([service, spans]) => ({
      resource: { attributes: [{ key: "service.name", value: { stringValue: service } }] },
      scopeSpans: [{ scope: { name: "miraviz-it" }, spans }],
    })),
  };
}

export function zipkinPayload(trace) {
  return trace.spans.map((s) => ({
    traceId: trace.traceId,
    id: s.spanId,
    ...(s.parentSpanId ? { parentId: s.parentSpanId } : {}),
    name: s.name,
    kind: s.parent < 0 ? "SERVER" : "CLIENT",
    timestamp: s.start,
    duration: s.dur,
    localEndpoint: { serviceName: s.service },
    tags: { "it.depth": String(s.depth), ...(s.error ? { error: "synthetic error" } : {}) },
  }));
}

// ---------------------------------------------------------------- profiles
export const PROFILE_APP = "miraviz-it";
export const PROFILE_COUNT = 30; // one pprof per minute, last 30 min
export const PROFILE_STACKS = [
  [["main.main", "main.handleRequest", "main.fib"], 600],
  [["main.main", "main.handleRequest", "main.render", "main.escape"], 200],
  [["main.main", "main.handleRequest", "main.render", "main.template"], 120],
  [["main.main", "main.worker", "crypto/sha256.block"], 300],
  [["main.main", "runtime.gcBgMarkWorker"], 80],
];
export const PROFILE_SAMPLE_TOTAL = PROFILE_STACKS.reduce((a, [, v]) => a + v, 0); // 1300 samples per profile

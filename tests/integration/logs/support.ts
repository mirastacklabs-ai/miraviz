// LG5 helpers specific to the `logs` / `logs-compat` profiles; the shared harness (CLI, live server, HTTP) is ../support.ts.
// The backends under test come from IT_ENDPOINTS, so the same tests run against `logs` (Loki, VictoriaLogs, Elasticsearch 9,
// OpenSearch 3) and, in a separate run, `logs-compat` (Elasticsearch 8, OpenSearch 2).
export * from "../support.js";
import { anchorS, endpoints, iso } from "../support.js";
import { ANCHOR_MS, NEEDLE, NEEDLE_IDX, WINDOW_S, buildLogs, logCounts } from "../seed/common.mjs";

export interface SeedLine {
  ts: number;
  service: string;
  level: string;
  message: string;
}
/** The 20 000 seeded lines, oldest first (identical in every backend). */
export const lines: SeedLine[] = buildLogs();
export const counts: Record<string, number> = logCounts(lines);
export const needle = { text: NEEDLE, line: lines[NEEDLE_IDX] as SeedLine };
/** Cap used by the "-cap" source variants to exercise the fetch line limit. */
export const CAP = 500;
/** First line is at `startMs`; the window before the anchor is 6 h. */
export const startMs = ANCHOR_MS - WINDOW_S * 1000;
/** Query range covering every seeded line, with edges that fall on no line (1080 ms grid). */
export const FULL = { from: startMs - 500, to: anchorS * 1000 };

export interface Backend {
  /** Source name in miraviz.sources.json (the capped variant is `<name>-cap`). */
  name: string;
  type: "loki" | "victorialogs" | "elasticsearch";
  query: Record<string, unknown>;
  /** Source URL, which must never appear in a snapshot, page or API response. */
  url: string;
  /** A metric query (LogQL / LogsQL), when the backend has one (D-86). */
  metricQuery?: Record<string, unknown>;
}

const ES_QUERY = {
  index: "miraviz-logs",
  query: { match_all: {} },
  timeField: "@timestamp",
  fields: { message: "message", level: "level", labels: ["service"] },
};

export function backends(): Backend[] {
  const e = endpoints();
  const out: Backend[] = [];
  const add = (key: string, b: Omit<Backend, "url">): void => {
    const url = e[key];
    if (url !== undefined) out.push({ ...b, url });
  };
  add("loki", {
    name: "loki",
    type: "loki",
    query: { expr: '{service=~".+"}' },
    metricQuery: { expr: 'sum by (level) (count_over_time({service=~".+"}[5m]))' },
  });
  add("victorialogs", {
    name: "victorialogs",
    type: "victorialogs",
    query: { expr: "*" },
    metricQuery: { expr: "* | stats by (level) count() as n" },
  });
  add("elasticsearch", { name: "es9", type: "elasticsearch", query: ES_QUERY });
  add("opensearch", { name: "os3", type: "elasticsearch", query: ES_QUERY });
  add("elasticsearch8", { name: "es8", type: "elasticsearch", query: ES_QUERY });
  add("opensearch2", { name: "os2", type: "elasticsearch", query: ES_QUERY });
  return out;
}

/** Sources file: every backend with a dummy bearer token (the stacks have no auth; it must never be echoed), a capped
 *  variant of each, and one source that fails to connect. */
export function sourcesFile(): unknown {
  const sources: Record<string, unknown> = {};
  const auth = { type: "bearer", tokenEnv: "MIRAVIZ_IT_TOKEN" };
  for (const b of backends()) {
    const base: Record<string, unknown> = { type: b.type, url: b.url, auth };
    if (b.name.startsWith("os")) base["flavor"] = "opensearch";
    sources[b.name] = base;
    sources[`${b.name}-cap`] = { ...base, limits: { maxLogLines: CAP } };
  }
  const first = backends()[0] as Backend;
  sources["dead"] = { type: first.type, url: "http://127.0.0.1:1", auth };
  return { sources };
}

/** A spec with the volume chart (all lines, by level) and the log table, over `range` (default: every seeded line). */
export function logSpec(
  b: Backend,
  over: Record<string, unknown> = {},
  range: { from: number; to: number } = FULL,
): Record<string, unknown> {
  return {
    version: "1",
    title: `Logs from ${b.name}`,
    ask: "How many lines per level, and what are the newest?",
    time: { from: iso(range.from / 1000), to: iso(range.to / 1000) },
    data: { lines: { source: b.name, query: b.query } },
    panels: [
      {
        id: "volume",
        title: "Log volume by level",
        intent: "log-volume",
        data: "lines",
        transform: [{ op: "group_by_level", step: "5m" }],
        chart: "bar",
        rationale: "Count every line per 5 minutes, stacked by level.",
      },
      {
        id: "table",
        title: "Log lines",
        intent: "log-table",
        data: "lines",
        chart: "table",
        rationale: "The newest lines for context.",
      },
    ],
    ...over,
  };
}

/** Seeded lines with `fromMs <= ts <= toMs`, oldest first. */
export const within = (fromMs: number, toMs: number): SeedLine[] =>
  lines.filter((l) => l.ts >= fromMs && l.ts <= toMs);
export function countBy(ls: readonly SeedLine[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const l of ls) out[l.level] = (out[l.level] ?? 0) + 1;
  return out;
}

export interface Entry {
  ts: number;
  level: string;
  labels: Record<string, string>;
  message: string;
}
export interface PagePanel {
  config?: { option?: { series?: Array<{ name?: string }> } };
  seriesData?: Array<Array<[number, number | null]>>;
  widget?: {
    rows: Array<[number, number, string, number]>;
    columns: Array<{ key: string; dict?: string[] }>;
    totalRows: number;
    truncated: boolean;
  };
  notices?: string[];
  warnings?: unknown[];
  truncation?: { truncated: boolean; hits: Array<{ limit: string; max: number }> };
}
/** Sum of a volume chart per level name. */
export function volumeByLevel(
  names: Array<string | undefined>,
  seriesData: PagePanel["seriesData"],
): Record<string, number> {
  const out: Record<string, number> = {};
  (seriesData ?? []).forEach((s, i) => {
    const n = names[i] ?? `#${i}`;
    out[n] = s.reduce((a, p) => a + (p[1] ?? 0), 0);
  });
  return out;
}

async function count(b: Backend): Promise<number> {
  const get = async (path: string): Promise<string> =>
    (await fetch(b.url + path, { signal: AbortSignal.timeout(5000) })).text();
  if (b.type === "loki") {
    const q = encodeURIComponent('sum(count_over_time({service=~".+"}[361m]))');
    const j = JSON.parse(await get(`/loki/api/v1/query?query=${q}&time=${anchorS}`)) as {
      data: { result: Array<{ value: [number, string] }> };
    };
    return Number(j.data.result[0]?.value[1] ?? 0);
  }
  if (b.type === "victorialogs") {
    const q = encodeURIComponent("* | stats count() as n");
    const text = await get(
      `/select/logsql/query?query=${q}&start=${iso(anchorS - 22000)}&end=${iso(anchorS + 60)}`,
    );
    return Number((JSON.parse(text.split("\n")[0] as string) as { n: string }).n);
  }
  return (JSON.parse(await get("/miraviz-logs/_count")) as { count: number }).count;
}

/** Right after `seed` a backend may still serve a partial result (Loki reads from its ingesters while they settle): the
 *  smoke test polls for the same reason. Each backend gets its own 90 s until it holds all seeded lines. */
export async function waitSeeded(bs: Backend[]): Promise<void> {
  for (const b of bs) {
    const deadline = Date.now() + 90_000;
    let n = -1;
    let last = "no answer";
    for (;;) {
      try {
        n = await count(b);
        last = String(n);
      } catch (e) {
        n = -1;
        last = `error: ${(e as Error).message}`;
      }
      if (n === lines.length || Date.now() >= deadline) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    if (n !== lines.length)
      throw new Error(`${b.name}: last count ${last} of ${lines.length} seeded lines after 90 s`);
  }
}

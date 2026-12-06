// contracts §5.2.3 / §5.2.1: the `loki` connector.
// GET /loki/api/v1/query_range (query, limit, direction=backward, start/end in ns, step in s). A `streams` result is
// paged backward (page = min(remaining, 5000), next `end` = oldest ns timestamp, duplicates at that timestamp
// dropped) and parsed as `loki-streams`; a `matrix` result (LogQL metric query) is parsed as `prometheus-matrix`.
import { parseStream } from "@miraviz/adapters";
import type {
  Connector,
  ConnectorRequest,
  ConnectorResult,
  HttpClient,
  ProbeResult,
  ResolvedSource,
} from "@miraviz/core";
import { fetchError, wrapAdapterError } from "./errors.js";
import {
  flagLineLimit,
  formatSeconds,
  msToNs,
  once,
  parseJsonBody,
  requireExpr,
  requireRange,
  runProbe,
} from "./shared.js";

const PAGE_MAX = 5000;
const PATH = ["loki", "api", "v1", "query_range"];

type Stream = { stream: Record<string, unknown>; values: Array<[string, string]> };

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function bad(source: ResolvedSource, detail: string): Error {
  return fetchError(source, "F_QUERY", `unexpected response from ${source.name}: ${detail}`);
}

export const lokiConnector: Connector = {
  type: "loki",
  timeless: false,

  async fetch(req: ConnectorRequest): Promise<ConnectorResult> {
    const { source, limits, http, signal } = req;
    const expr = requireExpr(source, "loki", req.query);
    const range = requireRange(source, "loki", req.range);
    const startNs = BigInt(msToNs(range.fromMs));
    const maxLines = limits.maxLogLines;
    const step = formatSeconds(range.stepMs);

    const request = (endNs: bigint, size: number) =>
      http.request(
        {
          method: "GET",
          path: PATH,
          params: {
            query: expr,
            limit: String(size),
            direction: "backward",
            start: startNs.toString(),
            end: endNs.toString(),
            step,
          },
          headers: { accept: "application/json" },
        },
        signal,
      );

    const kept: Stream[] = [];
    let keptCount = 0;
    let endNs = BigInt(msToNs(range.toMs));
    let boundary: bigint | undefined;
    let boundaryKeys = new Set<string>();
    let limitHit = false;

    for (let first = true; ; first = false) {
      const remaining = maxLines - keptCount;
      const size = Math.min(remaining, PAGE_MAX);
      const res = await request(endNs, size);
      let doc: unknown;
      try {
        doc = parseJsonBody(res.body);
      } catch (e) {
        throw wrapAdapterError(source, e);
      }
      const data = isObj(doc) && isObj(doc["data"]) ? doc["data"] : undefined;
      const type = data?.["resultType"];
      if (first && type === "matrix") {
        try {
          const parsed = await parseStream("prometheus-matrix", once(res.body), {
            limits,
            maxBytes: limits.maxResponseBytes,
            ...(req.metricTypeOverride !== undefined
              ? { metricTypeOverride: req.metricTypeOverride }
              : {}),
          });
          return {
            dataset: parsed.dataset,
            format: parsed.format,
            truncation: parsed.dataset.truncation,
          };
        } catch (e) {
          throw wrapAdapterError(source, e);
        }
      }
      if (type !== "streams" || !Array.isArray(data?.["result"])) {
        throw bad(source, `resultType is ${typeof type === "string" ? type : "missing"}`);
      }
      let pageRaw = 0;
      let oldest: bigint | undefined;
      let fresh = 0;
      for (const s of data["result"] as unknown[]) {
        if (!isObj(s) || !isObj(s["stream"]) || !Array.isArray(s["values"])) {
          throw bad(source, "result entry is not a stream with values");
        }
        const labelKey = JSON.stringify(Object.entries(s["stream"]).sort());
        const values: Array<[string, string]> = [];
        for (const v of s["values"] as unknown[]) {
          if (
            !Array.isArray(v) ||
            typeof v[0] !== "string" ||
            !/^\d+$/.test(v[0]) ||
            typeof v[1] !== "string"
          ) {
            throw bad(source, "malformed value");
          }
          pageRaw++;
          const ts = BigInt(v[0]);
          if (oldest === undefined || ts < oldest) oldest = ts;
          if (ts === boundary && boundaryKeys.has(`${v[0]}\u0000${labelKey}\u0000${v[1]}`))
            continue;
          if (keptCount + fresh >= maxLines) continue;
          values.push([v[0], v[1]]);
          fresh++;
        }
        if (values.length > 0) kept.push({ stream: s["stream"], values });
      }
      keptCount += fresh;
      if (oldest === undefined || fresh === 0) break; // empty page, or no progress
      if (keptCount >= maxLines) {
        limitHit = pageRaw >= size;
        break;
      }
      if (oldest <= startNs) break;
      // Remember what sits at the new boundary so the next page can drop repeats of it.
      boundary = oldest;
      boundaryKeys = new Set<string>();
      for (const s of kept) {
        const labelKey = JSON.stringify(Object.entries(s.stream).sort());
        for (const [t, line] of s.values) {
          if (BigInt(t) === boundary) boundaryKeys.add(`${t}\u0000${labelKey}\u0000${line}`);
        }
      }
      endNs = oldest;
    }

    const body = new TextEncoder().encode(
      JSON.stringify({ status: "success", data: { resultType: "streams", result: kept } }),
    );
    try {
      const parsed = await parseStream("loki-streams", once(body), {
        limits,
        maxBytes: Number.MAX_SAFE_INTEGER,
      });
      if (limitHit) {
        const f = flagLineLimit(parsed.dataset, maxLines);
        return { dataset: f.dataset, format: parsed.format, truncation: f.truncation };
      }
      return {
        dataset: parsed.dataset,
        format: parsed.format,
        truncation: parsed.dataset.truncation,
      };
    } catch (e) {
      throw wrapAdapterError(source, e);
    }
  },

  probe(source: ResolvedSource, http: HttpClient, signal: AbortSignal): Promise<ProbeResult> {
    return runProbe(
      source,
      http,
      signal,
      { method: "GET", path: ["loki", "api", "v1", "labels"] },
      (body) => {
        try {
          const j = parseJsonBody(body);
          return isObj(j) && j["status"] === "success";
        } catch {
          return false;
        }
      },
      "not a Loki API",
    );
  },
};

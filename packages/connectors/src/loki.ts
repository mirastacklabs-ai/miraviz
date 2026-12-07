// contracts §5.2.3 / §5.2.1: the `loki` connector.
// GET /loki/api/v1/query_range (query, limit, direction=backward, start/end in ns, step in s). A `streams` result is
// paged backward (page = min(remaining, 5000), next `end` = oldest ns + 1 because Loki's `end` is exclusive, repeats at the
// boundary timestamp dropped) and parsed as `loki-streams`; a `matrix` result (LogQL metric query) is parsed as `prometheus-matrix`.
import { parseStream } from "@miraviz/adapters";
import type {
  Connector,
  ConnectorRequest,
  ConnectorResult,
  HttpClient,
  ProbeResult,
  ResolvedSource,
} from "@miraviz/core";
import { backendError, backendMessage, fetchError, wrapAdapterError } from "./errors.js";
import {
  flagLineLimit,
  formatSeconds,
  msToNs,
  nextPage,
  once,
  pagingDeadline,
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

    const request = (endNs: bigint, size: number, maxBytes: number | undefined, sig: AbortSignal) =>
      http.request(
        {
          ...(maxBytes !== undefined ? { maxBytes } : {}),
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
        sig,
      );

    const kept: Stream[] = [];
    let keptCount = 0;
    let endNs = BigInt(msToNs(range.toMs));
    // Entries at the oldest timestamp seen so far; the next page re-fetches that timestamp (D-54), repeats are dropped.
    let boundary: bigint | undefined;
    let boundaryKeys = new Set<string>();
    // Flagged as truncated (maxLogLines) whenever paging stops with more data possibly left. For Loki this is the
    // conservative flag: a full final page may also be the exact end of the data (D-54). Elasticsearch flags exactly.
    let limitHit = false;
    let totalBytes = 0;
    // A-Q04: one total deadline for all pages.
    const deadline = pagingDeadline(signal, limits.timeoutMs);

    try {
      for (let first = true; ; first = false) {
        const remaining = maxLines - keptCount;
        const size = Math.min(remaining, PAGE_MAX);
        // D-56 + A-Q03: maxResponseBytes caps the SUM of all page bodies: a later page may read only what is left, and
        // hitting that share (or the deadline) stops paging with the pages kept so far, flagged.
        const res = await nextPage(
          source,
          (maxBytes, sig) => request(endNs, size, maxBytes, sig),
          first,
          limits.maxResponseBytes - totalBytes,
          deadline,
        );
        if (res === null) {
          limitHit = true;
          break;
        }
        // Defensive (C3b review Q06): unreachable while later pages are capped at the bytes left (A-Q03); kept so a
        // change there can never let the page sum pass maxResponseBytes (D-56).
        if (!first && totalBytes + res.body.byteLength > limits.maxResponseBytes) {
          limitHit = true;
          break;
        }
        totalBytes += res.body.byteLength;
        let doc: unknown;
        try {
          doc = parseJsonBody(res.body);
        } catch (e) {
          throw wrapAdapterError(source, e);
        }
        if (isObj(doc) && doc["status"] === "error") {
          const msg = backendMessage(res.body);
          throw backendError(source, msg === "" ? "backend returned status error" : msg);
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
        let oldestKeys = new Set<string>(); // every entry of this page at `oldest`, tracked while scanning (O(page))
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
            const key = `${v[0]}\u0000${labelKey}\u0000${v[1]}`;
            if (oldest === undefined || ts < oldest) {
              oldest = ts;
              oldestKeys = new Set<string>();
            }
            if (ts === oldest) oldestKeys.add(key);
            if (ts === boundary && boundaryKeys.has(key)) continue;
            if (keptCount + fresh >= maxLines) continue;
            values.push([v[0], v[1]]);
            fresh++;
          }
          if (values.length > 0) kept.push({ stream: s["stream"], values });
        }
        keptCount += fresh;
        if (oldest === undefined) break; // empty page: exhausted
        if (keptCount >= maxLines) {
          limitHit = pageRaw >= size;
          break;
        }
        if (oldest <= startNs) break; // reached the start of the range
        if (fresh === 0) {
          // Nothing new. A short page of only repeats is the normal end (the re-fetched boundary); a full page means no
          // progress (more than a page of entries at one ns, or a backend ignoring `end`): stop and flag (D-54).
          if (pageRaw >= size) limitHit = true;
          break;
        }
        if (oldest === boundary) for (const k of oldestKeys) boundaryKeys.add(k);
        else {
          boundary = oldest;
          boundaryKeys = oldestKeys;
        }
        // Loki's `end` is exclusive ([start, end)): +1 ns re-fetches the entries sharing the oldest timestamp (D-54).
        // `start` is inclusive, so entries at the start ns are returned; `oldest <= start` above ends paging.
        endNs = oldest + 1n;
      }
    } finally {
      deadline.dispose();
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

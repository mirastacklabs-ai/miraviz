// contracts §5.2.3 / §5.2.1: the `elasticsearch` connector (Elasticsearch 8-9, OpenSearch 2-3; D-08).
// POST /<index>/_search with the user's query DSL AND-ed with a range filter on `timeField` (epoch_millis), sorted
// newest first with `_doc` as tiebreak, paged with `search_after` (page = min(remaining, 10000)) until the end of the
// results or `maxLogLines`. Parsed as `es-search` with a fieldMap from `timeField` + `fields`. `flavor` changes no
// behaviour: both backends take the same request and return the same `hits` document.
import { parseStream } from "@miraviz/adapters";
import type {
  Connector,
  ConnectorRequest,
  ConnectorResult,
  HttpClient,
  LogFieldMap,
  ProbeResult,
  ResolvedSource,
} from "@miraviz/core";
import { canonicalJson } from "@miraviz/core";
import { backendMessage, fetchError, wrapAdapterError } from "./errors.js";
import {
  flagLineLimit,
  nextPage,
  once,
  pagingDeadline,
  parseJsonBody,
  requireRange,
  runProbe,
} from "./shared.js";

const PAGE_MAX = 10000;
/** contracts §3.5 `index` pattern, re-checked here (defence in depth: the index becomes a URL path segment). */
const INDEX_RE = /^(?!_)[A-Za-z0-9.*,:+-]{1,256}$/;

/** `timed_out` or failed shards mean partial data: F_QUERY with the first failure reason, never shown as complete (D-55). */
function checkComplete(source: ResolvedSource, doc: unknown): void {
  if (!isObj(doc)) return;
  const shards = isObj(doc["_shards"]) ? doc["_shards"] : undefined;
  const failed = typeof shards?.["failed"] === "number" ? shards["failed"] : 0;
  if (doc["timed_out"] !== true && !(failed > 0)) return;
  const failures = Array.isArray(shards?.["failures"]) ? shards["failures"] : [];
  const first = failures[0];
  let reason = "";
  if (isObj(first) && first["reason"] !== undefined) {
    reason = backendMessage(JSON.stringify({ error: first["reason"] }));
  }
  if (reason === "") reason = doc["timed_out"] === true ? "search timed out" : "shard failures";
  throw fetchError(source, "F_QUERY", `${source.name}: query failed: ${reason}`);
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export const elasticsearchConnector: Connector = {
  type: "elasticsearch",
  timeless: false,

  async fetch(req: ConnectorRequest): Promise<ConnectorResult> {
    const { source, limits, http, signal } = req;
    const q = (isObj(req.query) ? req.query : {}) as {
      index?: unknown;
      query?: unknown;
      timeField?: unknown;
      fields?: { message?: unknown; level?: unknown; labels?: unknown };
    };
    if (
      typeof q.index !== "string" ||
      !(INDEX_RE.test(q.index) || q.index === "_all") ||
      !isObj(q.query) ||
      typeof q.timeField !== "string" ||
      q.timeField === "" ||
      !isObj(q.fields) ||
      typeof q.fields.message !== "string" ||
      q.fields.message === "" ||
      (q.fields.level !== undefined && typeof q.fields.level !== "string") ||
      (q.fields.labels !== undefined &&
        !(Array.isArray(q.fields.labels) && q.fields.labels.every((l) => typeof l === "string")))
    ) {
      throw fetchError(
        source,
        "F_QUERY",
        `${source.name}: elasticsearch query needs a valid index, query, timeField, fields.message and string fields.level/labels`,
      );
    }
    const range = requireRange(source, "elasticsearch", req.range);
    const fieldMap: LogFieldMap = {
      time: q.timeField,
      message: q.fields.message,
      ...(typeof q.fields.level === "string" ? { level: q.fields.level } : {}),
      ...(Array.isArray(q.fields.labels) ? { labels: q.fields.labels as string[] } : {}),
    };
    // `q.query` (the user's query DSL) is passed through unchanged, and only to `_search` (D-57). The range is
    // inclusive on both ends (gte/lte, as contracts §5.2.3 specifies); the Loki `end` is exclusive, VictoriaLogs and
    // Prometheus are inclusive.
    const filter = [
      q.query,
      { range: { [q.timeField]: { gte: range.fromMs, lte: range.toMs, format: "epoch_millis" } } },
    ];
    const sort = [{ [q.timeField]: "desc" }, { _doc: "asc" }];
    const maxLines = limits.maxLogLines;

    const sources: unknown[] = [];
    let searchAfter: unknown[] | undefined;
    let limitHit = false;
    let totalBytes = 0;
    // A-Q04: one total deadline for all pages.
    const deadline = pagingDeadline(signal, limits.timeoutMs);
    try {
      for (let first = true; ; first = false) {
        const remaining = maxLines - sources.length;
        // One extra hit on the final page tells "exactly maxLogLines" from "more": the truncation flag is exact (Q09).
        // (Loki cannot over-request this way and keeps the conservative flag.)
        const size = remaining < PAGE_MAX ? remaining + 1 : PAGE_MAX;
        const body = {
          query: { bool: { filter } },
          sort,
          size,
          ...(searchAfter !== undefined ? { search_after: searchAfter } : {}),
        };
        const index = q.index;
        // D-56 + A-Q03: maxResponseBytes caps the SUM of all page bodies: a later page may read only what is left, and
        // hitting that share (or the deadline) stops paging with the hits kept so far, flagged.
        const res = await nextPage(
          source,
          (maxBytes, sig) =>
            http.request(
              {
                method: "POST",
                path: [index, "_search"],
                body: canonicalJson(body),
                headers: { accept: "application/json", "content-type": "application/json" },
                ...(maxBytes !== undefined ? { maxBytes } : {}),
              },
              sig,
            ),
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
        let hits: unknown[];
        try {
          const doc = parseJsonBody(res.body);
          checkComplete(source, doc);
          const h = isObj(doc) && isObj(doc["hits"]) ? doc["hits"]["hits"] : undefined;
          if (!Array.isArray(h)) throw new Error("missing hits.hits array");
          hits = h;
        } catch (e) {
          throw wrapAdapterError(source, e);
        }
        const take = Math.min(hits.length, remaining);
        for (const h of hits.slice(0, take)) {
          if (!isObj(h) || !isObj(h["_source"])) {
            throw fetchError(
              source,
              "F_QUERY",
              `unexpected response from ${source.name}: hit has no _source object`,
            );
          }
          sources.push({ _source: h["_source"] });
        }
        if (hits.length > remaining) {
          limitHit = true; // the extra hit proves there is more
          break;
        }
        if (hits.length < size) break; // short page: exhausted
        const last = hits[hits.length - 1] as Record<string, unknown>;
        if (!Array.isArray(last["sort"])) {
          throw fetchError(
            source,
            "F_QUERY",
            `unexpected response from ${source.name}: hit has no sort values for search_after`,
          );
        }
        searchAfter = last["sort"] as unknown[];
      }
    } finally {
      deadline.dispose();
    }

    try {
      const parsed = await parseStream(
        "es-search",
        once(new TextEncoder().encode(JSON.stringify({ hits: { hits: sources } }))),
        { limits, maxBytes: Number.MAX_SAFE_INTEGER, fieldMap },
      );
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
      { method: "GET", path: [] },
      (body) => {
        try {
          const j = parseJsonBody(body);
          return isObj(j) && isObj(j["version"]) && typeof j["version"]["number"] === "string";
        } catch {
          return false;
        }
      },
      "not an Elasticsearch/OpenSearch API",
    );
  },
};

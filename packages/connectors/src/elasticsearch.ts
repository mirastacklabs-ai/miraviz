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
import { fetchError, wrapAdapterError } from "./errors.js";
import { flagLineLimit, once, parseJsonBody, requireRange, runProbe } from "./shared.js";

const PAGE_MAX = 10000;

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export const elasticsearchConnector: Connector = {
  type: "elasticsearch",
  timeless: false,

  async fetch(req: ConnectorRequest): Promise<ConnectorResult> {
    const { source, limits, http, signal } = req;
    const q = req.query as {
      index?: unknown;
      query?: unknown;
      timeField?: unknown;
      fields?: { message?: unknown; level?: unknown; labels?: unknown };
    };
    if (
      typeof q.index !== "string" ||
      q.index === "" ||
      !isObj(q.query) ||
      typeof q.timeField !== "string" ||
      q.timeField === "" ||
      !isObj(q.fields) ||
      typeof q.fields.message !== "string" ||
      q.fields.message === ""
    ) {
      throw fetchError(
        source,
        "F_QUERY",
        `${source.name}: elasticsearch query needs index, query, timeField and fields.message`,
      );
    }
    const range = requireRange(source, "elasticsearch", req.range);
    const fieldMap: LogFieldMap = {
      time: q.timeField,
      message: q.fields.message,
      ...(typeof q.fields.level === "string" ? { level: q.fields.level } : {}),
      ...(Array.isArray(q.fields.labels) ? { labels: q.fields.labels as string[] } : {}),
    };
    const filter = [
      q.query,
      { range: { [q.timeField]: { gte: range.fromMs, lte: range.toMs, format: "epoch_millis" } } },
    ];
    const sort = [{ [q.timeField]: "desc" }, { _doc: "asc" }];
    const maxLines = limits.maxLogLines;

    const sources: unknown[] = [];
    let searchAfter: unknown[] | undefined;
    let limitHit = false;
    for (;;) {
      const remaining = maxLines - sources.length;
      const size = Math.min(remaining, PAGE_MAX);
      const body = {
        query: { bool: { filter } },
        sort,
        size,
        ...(searchAfter !== undefined ? { search_after: searchAfter } : {}),
      };
      const res = await http.request(
        {
          method: "POST",
          path: [q.index, "_search"],
          body: canonicalJson(body),
          headers: { accept: "application/json", "content-type": "application/json" },
        },
        signal,
      );
      let hits: unknown[];
      try {
        const doc = parseJsonBody(res.body);
        const h = isObj(doc) && isObj(doc["hits"]) ? doc["hits"]["hits"] : undefined;
        if (!Array.isArray(h)) throw new Error("missing hits.hits array");
        hits = h;
      } catch (e) {
        throw wrapAdapterError(source, e);
      }
      for (const h of hits) {
        if (!isObj(h) || !isObj(h["_source"])) {
          throw fetchError(
            source,
            "F_QUERY",
            `unexpected response from ${source.name}: hit has no _source object`,
          );
        }
        sources.push({ _source: h["_source"] });
      }
      if (hits.length === 0 || hits.length < size) break;
      if (sources.length >= maxLines) {
        limitHit = true;
        break;
      }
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

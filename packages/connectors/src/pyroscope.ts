// contracts §5.2.3: the `pyroscope` connector (Grafana Pyroscope).
// POST /querier.v1.QuerierService/SelectMergeProfile, Connect unary, Content-Type application/proto. Body: protobuf
// SelectMergeProfileRequest { 1 profile_typeID (string), 2 label_selector (string), 3 start (int64 ms), 4 end (int64 ms) }
// (field numbers verified against pyroscope api/querier/v1/querier.proto). The query "<type>{<selector>}" is split at
// its first `{`; a query without `{` sends the selector "{}". The response is an uncompressed google.v1.Profile,
// parsed as `pprof` (format given). Probe: POST /querier.v1.QuerierService/ProfileTypes with an empty proto body; ok
// only on a 2xx application/proto body that is a well-formed ProfileTypesResponse (repeated field 1 messages).
import { protoReader, protoWrite } from "@miraviz/core";
import type {
  Connector,
  ConnectorRequest,
  ConnectorResult,
  HttpClient,
  ProbeResult,
  ResolvedSource,
} from "@miraviz/core";
import { fetchError } from "./errors.js";
import { ERROR_SNIFF_BYTES, guardProbe, isObj, parsePprofBody, requireRange } from "./shared.js";

const SERVICE = "querier.v1.QuerierService";
const MAX_QUERY_CHARS = 4096;

/** Splits "<profile type>{<selector>}" at the first `{`. F_QUERY (before any request) on a bad shape. */
function splitQuery(source: ResolvedSource, query: unknown): { type: string; selector: string } {
  const bad = (why: string) =>
    fetchError(source, "F_QUERY", `${source.name}: pyroscope query ${why}`);
  if (!isObj(query)) throw bad("must be an object");
  const q = query["query"];
  if (typeof q !== "string" || q.trim() === "") throw bad("needs a non-empty query");
  if (q.length > MAX_QUERY_CHARS) throw bad(`is longer than ${MAX_QUERY_CHARS} characters`);
  const i = q.indexOf("{");
  const type = (i < 0 ? q : q.slice(0, i)).trim();
  if (type === "") throw bad("needs a profile type before the label selector");
  if (i < 0) return { type, selector: "{}" };
  const selector = q.slice(i).trim();
  if (!selector.endsWith("}")) throw bad("has an unterminated label selector");
  return { type, selector };
}

/** Unit of a Pyroscope profile type id `<name>:<sample type>:<sample unit>:<period type>:<period unit>`. */
function unitOfType(type: string): "cpu-ns" | "bytes" | "count" {
  const unit = type.split(":")[2];
  return unit === "nanoseconds" ? "cpu-ns" : unit === "bytes" ? "bytes" : "count";
}

/** True when `body` is a well-formed protobuf message whose every field is a length-delimited field 1. */
function isProfileTypesResponse(body: Uint8Array): boolean {
  try {
    const r = protoReader(body);
    for (let f = r.next(); f !== null; f = r.next()) {
      if (f.field !== 1 || !(f.value instanceof Uint8Array)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export const pyroscopeConnector: Connector = {
  type: "pyroscope",
  timeless: false,

  async fetch(req: ConnectorRequest): Promise<ConnectorResult> {
    const { source, query, limits, http, signal } = req;
    const { type, selector } = splitQuery(source, query);
    const range = requireRange(source, "pyroscope", req.range);
    const body = protoWrite([
      { field: 1, value: type },
      { field: 2, value: selector },
      { field: 3, value: BigInt(Math.round(range.fromMs)) },
      { field: 4, value: BigInt(Math.round(range.toMs)) },
    ]);
    const res = await http.request(
      {
        method: "POST",
        path: [SERVICE, "SelectMergeProfile"],
        body,
        headers: { accept: "application/proto", "content-type": "application/proto" },
      },
      signal,
    );
    // D-115: nothing matched. A zero-length application/proto body is an empty profile dataset (not an error; any
    // other empty 200 stays F_QUERY); a pprof with no samples already parses to one.
    if (
      res.body.byteLength === 0 &&
      (res.headers["content-type"] ?? "").toLowerCase().startsWith("application/proto")
    ) {
      return {
        dataset: {
          kind: "profile",
          unit: unitOfType(type),
          samples: [],
          truncation: { truncated: false, hits: [] },
        },
        format: "pprof",
        truncation: { truncated: false, hits: [] },
      };
    }
    const parsed = await parsePprofBody(source, res.body, limits);
    // Real Pyroscope 2.5.1 answers "nothing matched" with a 6-byte profile (empty sample type, no samples): the
    // adapter reads it as unit `count`, so an empty result takes its unit from the profile type instead.
    if (parsed.dataset.kind === "profile" && parsed.dataset.samples.length === 0) {
      return { ...parsed, dataset: { ...parsed.dataset, unit: unitOfType(type) } };
    }
    return parsed;
  },

  probe(source: ResolvedSource, http: HttpClient, signal: AbortSignal): Promise<ProbeResult> {
    return guardProbe(
      source,
      async () => {
        const res = await http.request(
          {
            method: "POST",
            path: [SERVICE, "ProfileTypes"],
            body: new Uint8Array(0),
            headers: { accept: "application/proto", "content-type": "application/proto" },
          },
          signal,
        );
        const ct = (res.headers["content-type"] ?? "").toLowerCase();
        return (
          ct.startsWith("application/proto") &&
          res.body.byteLength <= ERROR_SNIFF_BYTES &&
          isProfileTypesResponse(res.body)
        );
      },
      "not a Pyroscope API",
    );
  },
};

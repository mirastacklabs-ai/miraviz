import type { ConnectorType, QueryOf, QueryShapeIssue } from "../contracts/index.js";
import { sanitizeText } from "../helpers/text.js";
import { comparePointers } from "./compare.js";
import { mapErrors } from "./map-errors.js";
import { validatorAt } from "./schema.js";

const CONNECTOR_TYPES: readonly string[] = [
  "prometheus",
  "loki",
  "victorialogs",
  "elasticsearch",
  "jaeger",
  "tempo",
  "zipkin",
  "pyroscope",
  "pprof-http",
];

const ES_QUERY_MAX_BYTES = 16384;
const ES_QUERY_MAX_DEPTH = 32;

function depthExceeds(value: unknown, max: number, depth = 0): boolean {
  if (value === null || typeof value !== "object") return false;
  if (depth >= max) return true;
  return Object.values(value).some((v) => depthExceeds(v, max, depth + 1));
}

/** Pure. Pointers are relative to the query object (contracts §3.5). */
export function checkQueryShape(type: ConnectorType, query: unknown): QueryShapeIssue[] {
  if (!CONNECTOR_TYPES.includes(type)) {
    return [
      { pointer: "", message: sanitizeText(`unknown connector type ${JSON.stringify(type)}`, 300) },
    ];
  }
  const validate = validatorAt(`#/$defs/query~1${type}`);
  if (!validate) return [{ pointer: "", message: "no query schema for this connector type" }];
  const issues = (validate(query) ? [] : mapErrors([...(validate.errors ?? [])], query)).map(
    (i) => ({
      pointer: i.pointer,
      message: sanitizeText(i.suggestion ? `${i.message} (${i.suggestion})` : i.message, 300),
    }),
  );
  if (type === "elasticsearch" && issues.length === 0) {
    const dsl = (query as { query: unknown }).query;
    if (new TextEncoder().encode(JSON.stringify(dsl)).length > ES_QUERY_MAX_BYTES) {
      issues.push({ pointer: "/query", message: `must be ≤ ${ES_QUERY_MAX_BYTES} bytes as JSON` });
    } else if (depthExceeds(dsl, ES_QUERY_MAX_DEPTH)) {
      issues.push({
        pointer: "/query",
        message: `must not be nested deeper than ${ES_QUERY_MAX_DEPTH} levels`,
      });
    }
  }
  if (type === "pprof-http" && issues.length === 0) {
    const q = query as { profile: string; seconds?: number };
    if (q.profile !== "cpu" && q.seconds !== undefined) {
      issues.push({ pointer: "/seconds", message: 'only allowed with profile "cpu"' });
    }
  }
  return issues.sort(
    (a, b) =>
      comparePointers(a.pointer, b.pointer) ||
      (a.message < b.message ? -1 : a.message > b.message ? 1 : 0),
  );
}

/** Type guard: `checkQueryShape(type, q).length === 0`. */
export function isQueryOf<T extends ConnectorType>(type: T, q: unknown): q is QueryOf<T> {
  return checkQueryShape(type, q).length === 0;
}

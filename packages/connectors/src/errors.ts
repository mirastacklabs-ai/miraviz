// contracts §5.2.2: F_* construction. Every message is scrubbed of secrets first, then sanitized and cut to 300
// by the FetchError constructor.
//
// RULE: connector code never calls `new FetchError(...)`. Use `fetchError()` (scrubs every secret of the source) or
// `backendError()` (backend message: F_LIMIT on a size refusal, else F_QUERY). `test/no-raw-fetcherror.test.ts` fails
// on any `new FetchError(` under src/ outside this file. (Before a source exists, e.g. an unknown source name or a
// failed resolve, there is nothing to scrub; those use `preSourceError` below.)
import {
  FetchError,
  isFetchError,
  isMiravizError,
  sanitizeText,
  type FetchErrorCode,
  type ResolvedSource,
} from "@miraviz/core";
import { sourceInternals } from "./source.js";

/** Backend refusals about size (Prometheus resolution cap, ES max_result_window, Loki max entries). */
const SIZE_REFUSAL =
  /exceeded maximum resolution|max_result_window|max(?:imum)? (?:number of )?entries|too many (?:points|samples|series)|result window is too large|response too large|query result is too large/i;

/** Builds a FetchError whose text is scrubbed of every secret of `source`. */
export function fetchError(
  source: ResolvedSource,
  code: FetchErrorCode,
  message: string,
  status?: number,
): FetchError {
  const scrub = sourceInternals(source).scrub;
  // Sanitize first so ANSI/bidi tricks cannot split a secret, then scrub, then let FetchError cut to 300.
  const clean = scrub(sanitizeText(scrub(message), 100000));
  return new FetchError(code, clean, status === undefined ? {} : { status });
}

/** For failures raised before a ResolvedSource exists (config problems, unknown source): the message carries only
 *  config names and fixed text, never a secret value, so there is nothing to scrub. */
export function preSourceError(code: FetchErrorCode, message: string): FetchError {
  return new FetchError(code, message);
}

/** Re-scrubs a FetchError raised elsewhere (safety net for connector code). */
export function rescrub(source: ResolvedSource, e: FetchError): FetchError {
  const out = fetchError(source, e.code, e.message, e.status);
  return out.message === e.message ? e : out;
}

/** Pulls the human message out of a backend error body (JSON `error`, `message`, ES `error.reason`) or the text. */
export function backendMessage(body: Uint8Array | string): string {
  const text = typeof body === "string" ? body : new TextDecoder("utf-8").decode(body);
  const trimmed = text.trim();
  if (trimmed.startsWith("{")) {
    try {
      const j = JSON.parse(trimmed) as Record<string, unknown>;
      const e = j["error"];
      if (typeof e === "string") return e;
      if (typeof e === "object" && e !== null) {
        const eo = e as Record<string, unknown>;
        const reason = eo["reason"] ?? eo["message"];
        const type = eo["type"];
        if (typeof reason === "string")
          return typeof type === "string" ? `${type}: ${reason}` : reason;
      }
      if (typeof j["message"] === "string") return j["message"];
      // Jaeger legacy API: {"data":null,"errors":[{"code":404,"msg":"trace not found"}]}
      const errs = j["errors"];
      if (Array.isArray(errs) && typeof errs[0] === "object" && errs[0] !== null) {
        const first = errs[0] as Record<string, unknown>;
        const m = first["msg"] ?? first["message"];
        if (typeof m === "string") return m;
      }
    } catch {
      /* fall through to raw text */
    }
  }
  return trimmed;
}

/** A backend error message (HTTP error body, or a 200 body carrying an error such as Prometheus status:"error").
 *  F_LIMIT when the backend refused on size, else F_QUERY. */
export function backendError(source: ResolvedSource, message: string, status?: number): FetchError {
  if (SIZE_REFUSAL.test(message)) {
    return fetchError(
      source,
      "F_LIMIT",
      `${source.name}: response exceeds backend limit: ${message}`,
      status,
    );
  }
  return fetchError(source, "F_QUERY", `${source.name}: query failed: ${message}`, status);
}

/** Wraps adapter failures on response bodies: E_PARSE → F_QUERY, E_FILE_TOO_LARGE → F_LIMIT. FetchErrors pass through
 *  (re-scrubbed); anything else becomes F_QUERY. */
export function wrapAdapterError(source: ResolvedSource, e: unknown): FetchError {
  if (isFetchError(e)) return rescrub(source, e);
  if (isMiravizError(e)) {
    const code = e.diagnostics[0]?.code;
    if (code === "E_FILE_TOO_LARGE") {
      return fetchError(source, "F_LIMIT", `${source.name}: response exceeds limit: ${e.message}`);
    }
    return fetchError(source, "F_QUERY", `unexpected response from ${source.name}: ${e.message}`);
  }
  const msg = e instanceof Error ? e.message : String(e);
  return fetchError(source, "F_QUERY", `unexpected response from ${source.name}: ${msg}`);
}

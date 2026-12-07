// contracts §4: parseSourcesConfig. Reuses the spec JSON parser (duplicate keys), the Ajv error mapper and the
// pointer order; only the schema (`schema/sources-v1.json`) and the E_SOURCES_CONFIG wording are specific here.
import Ajv2020 from "ajv/dist/2020.js";
import type { AnySchemaObject, ErrorObject, ValidateFunction } from "ajv/dist/2020.js";
import sourcesSchema from "../../../../schema/sources-v1.json";
import type { Diagnostic, FetchLimits, SourcesConfig } from "../contracts/index.js";
import { sanitizeText } from "../helpers/text.js";
import { comparePointers } from "../spec/compare.js";
import { parseJsonStrict } from "../spec/json-parse.js";
import { mapErrors, type Issue } from "../spec/map-errors.js";

/** 256 KiB (contracts §4). */
export const SOURCES_MAX_BYTES = 262144;
/** The file name contracts §4 fixes (`<cwd>/miraviz.sources.json`). */
export const SOURCES_FILE = "miraviz.sources.json";

/** Header names a source may never set (contracts §4), lower-case. Single source of truth for core and connectors. */
export const DENIED_HEADERS: ReadonlySet<string> = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "x-api-key",
  "host",
  "content-length",
  "content-type",
  "transfer-encoding",
  "connection",
  "te",
  "upgrade",
  // C3 A2-Q04: hop-by-hop and content-negotiation headers the HTTP client owns.
  "keep-alive",
  "expect",
  "proxy-connection",
  "trailer",
  "accept",
  "accept-encoding",
]);

/** A static header name (contracts §4); the same pattern as `schema/sources-v1.json` Headers.propertyNames. */
export const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;

/** A header value (static or resolved from `headersEnv`): printable ASCII and tab (schema Headers values). */
export const HEADER_VALUE = /^[\x20-\x7E\t]*$/;

/** Upper bounds of every `limits` field (schema Limits `maximum`; D-144). */
export const LIMIT_MAXIMA: Readonly<Record<keyof FetchLimits, number>> = Object.freeze({
  maxSeries: 10000,
  maxPointsPerSeries: 200000,
  maxLogLines: 1000000,
  maxSpansPerTrace: 100000,
  maxTracesPerSearch: 1000,
  timeoutMs: 600000,
  maxResponseBytes: 1073741824,
  maxConcurrency: 64,
});

/** Hosts a plain `http:` source may send credentials to (U1, D-140): loopback only. */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "[::1]", "localhost"]);

/** True when the source sends a credential: an `auth` other than none, or any `headersEnv` entry. */
export function sendsSecrets(def: { auth?: unknown; headersEnv?: unknown }): boolean {
  const auth = def.auth;
  const env = def.headersEnv;
  return (
    (typeof auth === "object" && auth !== null && (auth as { type?: unknown }).type !== "none") ||
    (typeof env === "object" && env !== null && Object.keys(env).length > 0)
  );
}

/** U1 (D-140): credentials never travel over plain `http:` unless the host is loopback (127.0.0.1, ::1, localhost). */
export function plainHttpRefused(url: URL): boolean {
  return url.protocol === "http:" && !LOOPBACK_HOSTS.has(url.hostname.toLowerCase());
}

/** The message for a source that would send credentials over plain http to a non-loopback host. */
export const PLAIN_HTTP_AUTH_MESSAGE =
  "auth and headersEnv need an https: url (plain http: is allowed only for 127.0.0.1, ::1 and localhost)";

let validator: ValidateFunction | undefined;
function validate(): ValidateFunction {
  if (!validator) {
    const ajv = new Ajv2020({
      strict: true,
      allErrors: true,
      unicode: false,
      verbose: true,
      logger: false,
    });
    validator = ajv.compile(sourcesSchema as unknown as AnySchemaObject);
  }
  return validator;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const escapeToken = (t: string): string => t.replaceAll("~", "~0").replaceAll("/", "~1");
const unescapeToken = (t: string): string => t.replaceAll("~1", "/").replaceAll("~0", "~");

function diagnostic(
  file: string,
  pointer: string,
  detail: string,
  suggestion: string | undefined,
): Diagnostic {
  return {
    code: "E_SOURCES_CONFIG",
    severity: "error",
    pointer,
    message: sanitizeText(`${file}: ${detail}`, 300),
    ...(suggestion ? { suggestion: sanitizeText(suggestion, 300) } : {}),
    file,
  };
}

function patternText(pointer: string): string {
  if (/\/url$/.test(pointer))
    return "must be an http: or https: URL without userinfo, query or fragment";
  if (/\/(userEnv|passwordEnv|tokenEnv|keyEnv)$/.test(pointer) || /\/headersEnv\//.test(pointer))
    return "must be an env-var name (A-Z, 0-9, _; not starting with a digit; max 128 chars)";
  if (/\/headers\//.test(pointer)) return "must be printable ASCII (no control characters)";
  return "must be a kebab-case source name (lowercase letters and digits, single hyphens)";
}

/** Ajv errors the generic mapper words for the spec; sources-specific wording replaces them. */
function toIssues(errors: ErrorObject[], data: unknown): Issue[] {
  const own: Issue[] = [];
  const rest: ErrorObject[] = [];
  for (const e of errors) {
    const p = e.instancePath;
    if (e.keyword === "false schema") {
      const name = p.split("/").pop() ?? "";
      own.push({
        kind: "schema",
        pointer: p,
        message:
          name === "flavor"
            ? "flavor is only allowed on prometheus and elasticsearch sources"
            : `${JSON.stringify(unescapeToken(name))} is not allowed here`,
      });
    } else if (e.keyword === "propertyNames") {
      const name = String((e.params as { propertyName?: unknown }).propertyName);
      const inHeaders = /\/headers(Env)?$/.test(p);
      own.push({
        kind: "schema",
        pointer: `${p}/${escapeToken(name)}`,
        message: inHeaders
          ? `header name ${JSON.stringify(name)} must match ^[A-Za-z0-9-]{1,64}$`
          : `source name ${JSON.stringify(name)} must be a kebab-case name (max 48 chars)`,
      });
    } else if (e.schemaPath.includes("/propertyNames/")) {
      // repeats the propertyNames error
    } else if (e.keyword === "pattern") {
      own.push({ kind: "schema", pointer: p, message: patternText(p) });
    } else {
      rest.push(e);
    }
  }
  return [...own, ...mapErrors(rest, data)];
}

/** Header-name rules the schema cannot express, for `headers` and `headersEnv` alike (U3): case-insensitive duplicates,
 *  the denylist, and a name in both maps. Plus the U1 plain-http rule for sources that send credentials. */
function crossFieldIssues(value: unknown): Issue[] {
  const out: Issue[] = [];
  const sources = (value as { sources?: unknown } | null)?.sources;
  if (sources === null || typeof sources !== "object" || Array.isArray(sources)) return out;
  for (const [name, raw] of Object.entries(sources)) {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) continue;
    const def = raw as Record<string, unknown>;
    const src = `/sources/${escapeToken(name)}`;
    const inMap = new Map<string, Set<string>>();
    for (const field of ["headers", "headersEnv"] as const) {
      const headers = def[field];
      const seenLower = new Set<string>();
      inMap.set(field, seenLower);
      if (headers === null || typeof headers !== "object" || Array.isArray(headers)) continue;
      for (const h of Object.keys(headers)) {
        const pointer = `${src}/${field}/${escapeToken(h)}`;
        const lower = h.toLowerCase();
        if (seenLower.has(lower)) {
          out.push({
            kind: "schema",
            pointer,
            message: `header ${JSON.stringify(h)} duplicates an earlier header (names are case-insensitive)`,
            suggestion: "keep one spelling of each header name",
          });
        }
        seenLower.add(lower);
        if (DENIED_HEADERS.has(lower)) {
          out.push({
            kind: "schema",
            pointer,
            message: `header ${JSON.stringify(h)} is not allowed`,
            suggestion: "credentials go through auth; the client owns transport headers",
          });
        }
        if (field === "headersEnv" && inMap.get("headers")?.has(lower) === true) {
          out.push({
            kind: "schema",
            pointer,
            message: `header ${JSON.stringify(h)} is in both headers and headersEnv`,
            suggestion: "keep a header in headers (plain value) or headersEnv (secret), not both",
          });
        }
      }
    }
    const url = def["url"];
    if (typeof url === "string" && sendsSecrets(def)) {
      let parsed: URL | undefined;
      try {
        parsed = new URL(url);
      } catch {
        parsed = undefined; // the schema reports a bad url
      }
      if (parsed !== undefined && plainHttpRefused(parsed)) {
        out.push({
          kind: "schema",
          pointer: `${src}/url`,
          message: PLAIN_HTTP_AUTH_MESSAGE,
          suggestion: "use https:, or drop auth and headersEnv for this source",
        });
      }
    }
  }
  return out;
}

/** Parse and validate the text of `miraviz.sources.json`. `config` is set only when there are no diagnostics. */
export function parseSourcesConfig(
  text: string,
  file: string,
): { config?: SourcesConfig; diagnostics: Diagnostic[] } {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const bytes = new TextEncoder().encode(text).length;
  if (bytes > SOURCES_MAX_BYTES) {
    return {
      diagnostics: [
        diagnostic(
          file,
          "",
          `is ${(bytes / 1024).toFixed(1)} KiB; the limit is 256 KiB`,
          "split or shorten the sources file",
        ),
      ],
    };
  }
  const parsed = parseJsonStrict(text);
  if (parsed.issues.length > 0) {
    return {
      diagnostics: parsed.issues
        .map((i) =>
          i.kind === "duplicate"
            ? diagnostic(
                file,
                "",
                `duplicate key ${JSON.stringify(i.detail)} at ${i.line}:${i.col}`,
                "remove one of the duplicate keys",
              )
            : diagnostic(
                file,
                "",
                `not valid JSON: ${i.detail} at ${i.line}:${i.col}`,
                "fix the JSON syntax",
              ),
        )
        .sort((a, b) => cmp(a.message, b.message)),
    };
  }
  const v = validate();
  const issues = v(parsed.value) ? [] : toIssues([...(v.errors ?? [])], parsed.value);
  issues.push(...crossFieldIssues(parsed.value));
  const seen = new Set<string>();
  const diagnostics: Diagnostic[] = [];
  for (const i of issues) {
    const d = diagnostic(
      file,
      i.pointer,
      i.kind === "unknown-field"
        ? i.message
        : `${i.pointer === "" ? "(root)" : i.pointer}: ${i.message}`,
      i.suggestion,
    );
    const key = `${d.pointer}\u0000${d.message}`;
    if (!seen.has(key)) {
      seen.add(key);
      diagnostics.push(d);
    }
  }
  if (diagnostics.length === 0) return { config: parsed.value as SourcesConfig, diagnostics };
  return {
    diagnostics: diagnostics.sort(
      (a, b) =>
        comparePointers(a.pointer, b.pointer) ||
        cmp(a.message, b.message) ||
        cmp(a.suggestion ?? "", b.suggestion ?? ""),
    ),
  };
}

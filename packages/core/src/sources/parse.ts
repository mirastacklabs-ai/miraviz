// contracts §4: parseSourcesConfig. Reuses the spec JSON parser (duplicate keys), the Ajv error mapper and the
// pointer order; only the schema (`schema/sources-v1.json`) and the E_SOURCES_CONFIG wording are specific here.
import Ajv2020 from "ajv/dist/2020.js";
import type { AnySchemaObject, ErrorObject, ValidateFunction } from "ajv/dist/2020.js";
import sourcesSchema from "../../../../schema/sources-v1.json";
import type { Diagnostic, SourcesConfig } from "../contracts/index.js";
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
]);

/** A static header name (contracts §4); the same pattern as `schema/sources-v1.json` Headers.propertyNames. */
export const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;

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
  if (/\/(userEnv|passwordEnv|tokenEnv|keyEnv)$/.test(pointer))
    return "must be an env-var name (A-Z, 0-9, _; not starting with a digit; max 128 chars)";
  if (/\/headers\//.test(pointer)) return "must be plain text without control characters";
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
      const inHeaders = /\/headers$/.test(p);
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

function deniedHeaderIssues(value: unknown): Issue[] {
  const out: Issue[] = [];
  const sources = (value as { sources?: unknown } | null)?.sources;
  if (sources === null || typeof sources !== "object" || Array.isArray(sources)) return out;
  for (const [name, def] of Object.entries(sources)) {
    const headers = (def as { headers?: unknown } | null)?.headers;
    if (headers === null || typeof headers !== "object" || Array.isArray(headers)) continue;
    const seenLower = new Set<string>();
    for (const h of Object.keys(headers)) {
      const lower = h.toLowerCase();
      if (seenLower.has(lower)) {
        out.push({
          kind: "schema",
          pointer: `/sources/${escapeToken(name)}/headers/${escapeToken(h)}`,
          message: `header ${JSON.stringify(h)} duplicates an earlier header (names are case-insensitive)`,
          suggestion: "keep one spelling of each header name",
        });
      }
      seenLower.add(lower);
      if (DENIED_HEADERS.has(h.toLowerCase())) {
        out.push({
          kind: "schema",
          pointer: `/sources/${escapeToken(name)}/headers/${escapeToken(h)}`,
          message: `header ${JSON.stringify(h)} is not allowed`,
          suggestion: "credentials go through auth; the client owns transport headers",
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
  issues.push(...deniedHeaderIssues(parsed.value));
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

// Ajv errors -> issues (contracts §3.1 "Diagnostic mapper"). Pure; no dependency on the diagnostic registry.
import type { AnySchemaObject, ErrorObject } from "ajv/dist/2020.js";
import { didYouMean, didYouMeanText } from "./did-you-mean.js";
import { deref, locate, rootSchema, validatorAt } from "./schema.js";

export interface Issue {
  kind: "unknown-field" | "schema";
  /** RFC 6901 pointer relative to the validated value. */
  pointer: string;
  /** Plain detail, not yet sanitized. */
  message: string;
  suggestion?: string;
}

/** `oneOf` unions that are told apart by the presence of one key (contracts §3.1). */
const KEY_SELECTED: Record<string, { key: string; present: string; absent: string }> = {
  DataEntry: { key: "source", present: "SourceEntry", absent: "FileEntry" },
  JaegerQuery: { key: "traceId", present: "JaegerTraceIdQuery", absent: "JaegerSearchQuery" },
  TempoQuery: { key: "traceId", present: "TempoTraceIdQuery", absent: "TempoSearchQuery" },
  ZipkinQuery: { key: "traceId", present: "ZipkinTraceIdQuery", absent: "ZipkinSearchQuery" },
};

const PATTERN_TEXT: Record<string, string> = {
  Id: "a kebab-case id (lowercase letters and digits, single hyphens, starts with a letter)",
  SourceName: "a kebab-case source name (lowercase letters and digits, single hyphens)",
  LabelName: "a label name (letters, digits, _ . : -; starts with a letter or _; max 128 chars)",
  PlainText: "plain text without control characters",
  Duration: 'a duration with one unit, e.g. "30s", "5m", "1h", "7d" (units ms s m h d w)',
  IsoTime: 'an ISO 8601 time with a timezone, e.g. "2026-12-06T10:00:00Z"',
  TimeExpr: '"now", "now-<duration>" or an ISO 8601 time with a timezone',
  Unit: "plain text without control characters",
};

const unescapeToken = (t: string): string => t.replaceAll("~1", "/").replaceAll("~0", "~");
const escapeToken = (t: string): string => t.replaceAll("~", "~0").replaceAll("/", "~1");

function getAt(data: unknown, pointer: string): unknown {
  let cur = data;
  for (const raw of pointer.split("/").slice(1)) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[unescapeToken(raw)];
  }
  return cur;
}

function jsonType(v: unknown): string {
  if (Array.isArray(v)) return "array";
  if (v === null) return "null";
  if (typeof v === "number") return Number.isInteger(v) ? "integer" : "number";
  return typeof v;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

const within = (path: string, parent: string): boolean =>
  path === parent || path.startsWith(`${parent}/`);

function branchName(branch: AnySchemaObject): string {
  if (typeof branch.title === "string") return branch.title;
  return (
    String(branch.$ref ?? "")
      .split("/")
      .pop() ?? ""
  );
}

function branchType(branch: AnySchemaObject): string | undefined {
  const t = deref(branch)?.type;
  return typeof t === "string" ? t : undefined;
}

function opNames(): string[] {
  const branches = (rootSchema.$defs?.Transform?.oneOf ?? []) as AnySchemaObject[];
  const names: string[] = [];
  for (const b of branches) {
    const op = b.properties?.op as AnySchemaObject | undefined;
    if (op?.const !== undefined) names.push(String(op.const));
    for (const v of (op?.enum ?? []) as unknown[]) names.push(String(v));
  }
  return names;
}

function describePattern(pattern: string): string {
  for (const [name, def] of Object.entries(
    (rootSchema.$defs ?? {}) as Record<string, AnySchemaObject>,
  )) {
    if (def.pattern === pattern && PATTERN_TEXT[name]) return PATTERN_TEXT[name];
  }
  if (pattern === "^[0-9a-fA-F]{16,32}$") return "16 to 32 hexadecimal characters";
  if (pattern.startsWith("^(?:_all|(?!_)")) {
    return 'an index name or pattern ("logs-*,app-*" is allowed; no "/", "?", "#"; no leading "_" except "_all")';
  }
  return `text matching ${pattern}`;
}

function suggestFrom(value: unknown, allowed: readonly unknown[]): string | undefined {
  if (typeof value !== "string") return undefined;
  const matches = didYouMean(
    value,
    allowed.filter((a): a is string => typeof a === "string"),
  );
  return matches.length > 0 ? didYouMeanText(matches) : undefined;
}

function translate(e: ErrorObject, data: unknown): Issue | null {
  const ip = e.instancePath;
  const p = e.params as Record<string, unknown>;
  const schema = (detail: string, suggestion?: string, pointer = ip): Issue => ({
    kind: "schema",
    pointer,
    message: detail,
    ...(suggestion ? { suggestion } : {}),
  });
  switch (e.keyword) {
    case "additionalProperties": {
      const name = String(p.additionalProperty);
      const props = (e.parentSchema as AnySchemaObject | undefined)?.properties;
      const allowed = props ? Object.keys(props) : [];
      const near = didYouMean(name, allowed);
      return {
        kind: "unknown-field",
        pointer: `${ip}/${escapeToken(name)}`,
        message: `unknown field ${JSON.stringify(name)}`,
        ...(near.length > 0
          ? { suggestion: didYouMeanText(near) }
          : allowed.length > 0
            ? { suggestion: `allowed: ${allowed.join(", ")}` }
            : {}),
      };
    }
    case "required":
      return schema(`missing required field ${JSON.stringify(String(p.missingProperty))}`);
    case "type":
      return schema(`must be ${String(Array.isArray(p.type) ? p.type.join(" or ") : p.type)}`);
    case "enum": {
      const allowed = (p.allowedValues as unknown[]) ?? [];
      return schema(
        `must be one of ${allowed.map((v) => JSON.stringify(v)).join(", ")}`,
        suggestFrom(getAt(data, ip), allowed),
      );
    }
    case "const":
      return schema(
        `must be ${JSON.stringify(p.allowedValue)}`,
        suggestFrom(getAt(data, ip), [p.allowedValue]),
      );
    case "pattern":
      return schema(`must be ${describePattern(String(p.pattern))}`);
    case "minLength":
      return schema(p.limit === 1 ? "must not be empty" : `must be ≥ ${String(p.limit)} chars`);
    case "maxLength":
      return schema(`must be ≤ ${String(p.limit)} chars`);
    case "minItems":
      return schema(p.limit === 1 ? "must not be empty" : `must have ≥ ${String(p.limit)} items`);
    case "maxItems":
      return schema(`must have ≤ ${String(p.limit)} items`);
    case "minProperties":
      return schema(p.limit === 1 ? "must not be empty" : `must have ≥ ${String(p.limit)} entries`);
    case "maxProperties":
      return schema(`must have ≤ ${String(p.limit)} entries`);
    case "minimum":
      return schema(`must be ≥ ${String(p.limit)}`);
    case "maximum":
      return schema(`must be ≤ ${String(p.limit)}`);
    case "uniqueItems":
      return schema(
        `must not contain duplicates (items ${String(p.j)} and ${String(p.i)} are equal)`,
      );
    case "propertyNames": {
      const name = String(p.propertyName);
      return schema(
        `key ${JSON.stringify(name)} must be a kebab-case id`,
        undefined,
        `${ip}/${escapeToken(name)}`,
      );
    }
    case "discriminator": {
      const ops = opNames();
      if (p.error === "mapping") {
        const tagValue = String(p.tagValue);
        const near = didYouMean(tagValue, ops);
        return schema(
          `unknown op ${JSON.stringify(tagValue)}`,
          near.length > 0 ? didYouMeanText(near) : `allowed: ${ops.join(", ")}`,
          `${ip}/op`,
        );
      }
      const obj = getAt(data, ip);
      if (isObject(obj) && "op" in obj)
        return schema("must be string", `allowed: ${ops.join(", ")}`, `${ip}/op`);
      return schema('missing required field "op"', `allowed: ${ops.join(", ")}`);
    }
    default:
      return schema(e.message ?? e.keyword);
  }
}

/** Pick the intended `oneOf` branch of `holder` for the value (null: none fits its JSON type). */
function selectBranch(holder: AnySchemaObject, value: unknown): number | null {
  const branches = holder.oneOf as AnySchemaObject[];
  const keyed = typeof holder.title === "string" ? KEY_SELECTED[holder.title] : undefined;
  if (keyed && isObject(value)) {
    const want = keyed.key in value ? keyed.present : keyed.absent;
    const idx = branches.findIndex((b) => branchName(b) === want);
    return idx >= 0 ? idx : null;
  }
  const fits = branches
    .map((b, i) => ({ i, t: branchType(b) }))
    .filter((x) => x.t === jsonType(value) || (x.t === "number" && jsonType(value) === "integer"));
  return fits.length === 1 ? fits[0]!.i : null;
}

function mapUnion(u: ErrorObject, data: unknown, depth: number): Issue[] {
  const where = u.instancePath;
  const value = getAt(data, where);
  const holder = u.parentSchema as AnySchemaObject | undefined;
  const generic: Issue = {
    kind: "schema",
    pointer: where,
    message: u.message ?? "does not match any allowed shape",
  };
  if (!holder || !Array.isArray(holder.oneOf)) return [generic];
  const idx = selectBranch(holder, value);
  if (idx === null) {
    const types = [
      ...new Set(
        (holder.oneOf as AnySchemaObject[])
          .map((b) => branchType(b))
          .filter((t): t is string => !!t),
      ),
    ];
    return [
      {
        kind: "schema",
        pointer: where,
        message: types.length > 0 ? `must be ${types.join(" or ")}` : generic.message,
      },
    ];
  }
  const at = locate(holder);
  const validate = at && depth < 4 ? validatorAt(`${at}/oneOf/${idx}`) : undefined;
  if (!validate) return [generic];
  const errors = validate(value) ? [] : [...(validate.errors ?? [])];
  if (errors.length === 0) return [generic];
  return mapErrors(errors, value, depth + 1).map((i) => ({
    ...i,
    pointer: `${where}${i.pointer}`,
  }));
}

/**
 * Select the intended branch of every failed `oneOf` and keep only its errors, drop Ajv's `if`/`oneOf` wrapper errors
 * (keeping what failed inside `then`), and turn the rest into issues. Input order is Ajv's, which is deterministic.
 */
export function mapErrors(errors: readonly ErrorObject[], data: unknown, depth = 0): Issue[] {
  const unions = errors.filter((e) => e.keyword === "oneOf");
  const nameErrors = errors.filter((e) => e.keyword === "propertyNames");
  const issues: Issue[] = [];
  const seen = new Set<string>();
  const push = (i: Issue): void => {
    const key = `${i.kind}\u0000${i.pointer}\u0000${i.message}`;
    if (!seen.has(key)) {
      seen.add(key);
      issues.push(i);
    }
  };
  for (const e of errors) {
    if (e.keyword === "if") continue;
    if (e.keyword === "oneOf") {
      mapUnion(e, data, depth).forEach(push);
      continue;
    }
    // Errors inside a failed union come from every branch; the selected branch is re-validated instead.
    if (
      unions.some((u) => within(e.instancePath, u.instancePath)) &&
      !e.schemaPath.includes("/then/")
    )
      continue;
    // The inner pattern/length errors of `propertyNames` repeat the `propertyNames` error.
    if (
      e.keyword !== "propertyNames" &&
      nameErrors.some((n) => n.instancePath === e.instancePath) &&
      ["pattern", "type", "minLength", "maxLength"].includes(e.keyword)
    ) {
      continue;
    }
    const issue = translate(e, data);
    if (issue) push(issue);
  }
  return issues;
}

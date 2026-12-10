// contracts §9, §5.2.4 (D-168): `miraviz sources discover <source>`: bounded names only, never data; never writes a file.
// A network command, next to `fetch`, `sources test` and `serve --live`.
import {
  DISCOVER_DEFAULT_LIMIT,
  DISCOVER_KINDS,
  DISCOVER_MAX_LIMIT,
  MiravizError,
  SOURCES_FILE,
  canonicalJson,
  didYouMean,
  didYouMeanText,
  isFetchError,
  parseTimeExpr,
  sanitizeText,
  type DiscoverKind,
  type DiscoverRequest,
  type DiscoverResult,
  type FetchErrorCode,
  type SourceDef,
} from "@miraviz/core";
import { checkDiscoverRequest, discoverSource, loadEnv } from "@miraviz/connectors";
import { loadSourcesConfig } from "./sources-config.js";
import { OUT_CAP, bytes, fail, failFrom, type Deps, type Io } from "./sources-cmd.js";

export const DISCOVER_USAGE =
  "sources discover <source> [--kind metrics|labels|label-values|logs|services|operations|profile-types] [--label <name>] [--service <name>] [--match <selector>] [--from <t> --to <t>] [--limit <n>] [--json]";

const KINDS: readonly DiscoverKind[] = [
  "metrics",
  "labels",
  "label-values",
  "logs",
  "services",
  "operations",
  "profile-types",
];
const FLAGS = ["--kind", "--label", "--service", "--match", "--from", "--to", "--limit"] as const;
type Flag = (typeof FLAGS)[number];
/** Default time range when neither --from nor --to is given. */
const DEFAULT_FROM = "now-1h";

/** User-facing advice per backend code, phrased for discovery (the fetch suggestions talk about queries and steps). */
const SUGGESTION: Record<FetchErrorCode, string> = {
  F_AUTH: "check auth in miraviz.sources.json and the env var in .env.local",
  F_TIMEOUT: "narrow --from/--to or --match, or raise limits.timeoutMs",
  F_QUERY: "check --match, --label and --service for this source type (see the query guide)",
  F_UNREACHABLE: "check the url and that the backend is running; miraviz sources test {source}",
  F_LIMIT: "narrow the list with --match or a shorter --from/--to",
};

const usageError = (detail: string): MiravizError =>
  new MiravizError("E_USAGE", sanitizeText(detail, 300), {
    suggestion: "run miraviz sources --help",
  });

interface Parsed {
  source: string;
  flags: Partial<Record<Flag, string>>;
}

function parseArgs(args: string[]): Parsed {
  let source: string | undefined;
  const flags: Partial<Record<Flag, string>> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (!a.startsWith("-")) {
      if (source !== undefined) throw usageError("sources discover takes exactly one source name");
      source = a;
      continue;
    }
    const eq = a.indexOf("=");
    const name = eq === -1 ? a : a.slice(0, eq);
    if (!(FLAGS as readonly string[]).includes(name)) {
      throw usageError(`unknown flag '${sanitizeText(name, 64)}'`);
    }
    let value: string | undefined;
    if (eq !== -1) value = a.slice(eq + 1);
    else {
      value = args[i + 1];
      i++;
    }
    if (value === undefined || value === "" || (eq === -1 && value.startsWith("--"))) {
      throw usageError(`${name} needs a value`);
    }
    if (flags[name as Flag] !== undefined) throw usageError(`${name} given twice`);
    flags[name as Flag] = value;
  }
  if (source === undefined) throw usageError("sources discover needs a source name");
  return { source, flags };
}

function timeOf(flag: string, value: string, now: number): number {
  try {
    return parseTimeExpr(value, now);
  } catch (e) {
    const m = e instanceof MiravizError ? e.message : "invalid time";
    throw usageError(`${flag} ${sanitizeText(value, 64)}: ${m}`);
  }
}

function buildRequest(
  type: SourceDef["type"],
  flags: Parsed["flags"],
  now: number,
): DiscoverRequest {
  const kind = (flags["--kind"] ?? DISCOVER_KINDS[type][0]) as DiscoverKind;
  if (!KINDS.includes(kind)) {
    throw usageError(`--kind must be one of: ${KINDS.join(", ")}`);
  }
  let limit: number = DISCOVER_DEFAULT_LIMIT;
  const rawLimit = flags["--limit"];
  if (rawLimit !== undefined) {
    if (!/^[0-9]{1,7}$/.test(rawLimit)) {
      throw usageError(`--limit must be an integer from 1 to ${DISCOVER_MAX_LIMIT}`);
    }
    limit = Number(rawLimit);
  }
  const from = flags["--from"];
  const to = flags["--to"];
  if ((from === undefined) !== (to === undefined)) {
    throw usageError("--from and --to must be given together");
  }
  const range = {
    fromMs: timeOf("--from", from ?? DEFAULT_FROM, now),
    toMs: timeOf("--to", to ?? "now", now),
  };
  const req: DiscoverRequest = { kind, range, limit };
  if (flags["--label"] !== undefined) req.label = flags["--label"];
  if (flags["--service"] !== undefined) req.service = flags["--service"];
  if (flags["--match"] !== undefined) req.match = flags["--match"];
  const problem = checkDiscoverRequest(type, req);
  if (problem !== undefined) throw usageError(problem);
  return req;
}

interface Doc {
  ok: true;
  source: string;
  type: string;
  kind: DiscoverKind;
  label?: string;
  service?: string;
  names: string[];
  count: number;
  truncated: boolean;
}

/** D-189: characters that are never printed raw: controls (C0 incl. tab and newline, DEL, C1), format characters
 *  (`Cf`: soft hyphen, zero-width, bidi, tag, BOM...), every default-ignorable code point (variation selectors,
 *  Hangul fillers, ...), U+2028/2029 and lone surrogates (a valid pair is one code point and does not match). */
const UNSAFE = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029\ud800-\udfff]/gu;
const UNSAFE_ONE = new RegExp(UNSAFE.source, "u");
/** Blank-looking names (quoted in text mode): whitespace, separators, private-use and unassigned code points, the
 *  Braille blank, the fillers, and a run of more than 3 combining marks. Confusables are out of scope. */
const BLANKISH = /[\s\p{Z}\p{Co}\p{Cn}\u2800\u3164\uffa0\u115f\u1160]|\p{Mn}{4,}/u;

/** Writes every unsafe character of a JSON text as `\uXXXX` (per UTF-16 code unit), so the text stays valid JSON. */
function escapeUnsafe(json: string): string {
  return json.replace(UNSAFE, (m) => {
    let out = "";
    for (let i = 0; i < m.length; i++) out += `\\u${m.charCodeAt(i).toString(16).padStart(4, "0")}`;
    return out;
  });
}

/** Human-mode name: bare, unless it has whitespace, an unsafe character or a leading `"` (then a JSON string). */
function displayName(name: string): string {
  // A bare name never holds a space, so the trailer line "truncated: true" can never be forged by one.
  const quote = BLANKISH.test(name) || UNSAFE_ONE.test(name) || name.startsWith('"');
  return quote ? escapeUnsafe(JSON.stringify(name)) : name;
}

/** The success document, cut (names from the end) to the 16 KiB stdout cap with `truncated: true`. */
function fitDoc(base: Omit<Doc, "names" | "count" | "truncated">, r: DiscoverResult): string {
  const render = (n: number): string => {
    const names = r.names.slice(0, n);
    const doc = canonicalJson({
      ...base,
      names,
      count: names.length,
      truncated: r.truncated || n < r.names.length,
    });
    return `${escapeUnsafe(doc)}\n`;
  };
  const all = render(r.names.length);
  if (bytes(all) <= OUT_CAP) return all;
  let lo = 0;
  let hi = r.names.length - 1; // the largest count that fits lies in [lo, hi]
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (bytes(render(mid)) <= OUT_CAP) lo = mid;
    else hi = mid - 1;
  }
  return render(lo);
}

function humanText(r: DiscoverResult): string {
  let text = "";
  let size = 0;
  let used = 0;
  for (const n of r.names) {
    const line = `${displayName(n)}\n`; // exact names (D-189): quoted and escaped when not plainly printable
    const b = bytes(line);
    if (size + b > OUT_CAP - 32) break;
    text += line;
    size += b;
    used++;
  }
  if (r.truncated || used < r.names.length) text += "truncated: true\n";
  return text;
}

/** `args` are the arguments after `sources discover`, without `--json`. */
export async function discoverCommand(
  args: string[],
  json: boolean,
  io: Io,
  deps: Deps,
): Promise<number> {
  try {
    const { source, flags } = parseArgs(args);
    const cwd = deps.cwd ?? process.cwd();
    const { config, diagnostics } = loadSourcesConfig(cwd, { required: true });
    if (config === null) return fail(io, json, diagnostics);
    if (!Object.hasOwn(config.sources, source)) {
      const near = didYouMean(source, Object.keys(config.sources));
      return fail(io, json, [
        {
          code: "E_SOURCE_UNKNOWN",
          severity: "error",
          pointer: "",
          message: sanitizeText(`source "${source}" is not in ${SOURCES_FILE}`, 300),
          suggestion: near.length > 0 ? didYouMeanText(near) : "run miraviz sources list",
        },
      ]);
    }
    const def = config.sources[source] as SourceDef;
    const now = deps.clock?.nowMs() ?? Date.now();
    const req = buildRequest(def.type, flags, now);
    const env = deps.env ?? loadEnv(cwd);
    let result: DiscoverResult;
    try {
      // The HTTP client and the discovery deadline own the timeouts: this signal never fires.
      result = await discoverSource(
        { config, env, ...(deps.runtime?.http !== undefined ? { http: deps.runtime.http } : {}) },
        source,
        req,
        new AbortController().signal,
      );
    } catch (e) {
      if (!isFetchError(e)) throw e;
      return fail(io, json, [
        {
          code: e.code,
          severity: "error",
          pointer: "",
          message: e.message,
          suggestion: SUGGESTION[e.code].replace("{source}", sanitizeText(source, 48)),
        },
      ]);
    }
    if (json) {
      io.out(
        fitDoc(
          {
            ok: true,
            source,
            type: def.type,
            kind: req.kind,
            ...(req.label !== undefined ? { label: req.label } : {}),
            ...(req.service !== undefined ? { service: req.service } : {}),
          },
          result,
        ),
      );
    } else {
      io.out(humanText(result));
    }
    return 0;
  } catch (e) {
    return failFrom(e, io, json);
  }
}

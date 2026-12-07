// contracts §4, §5.2: resolveSource and the secret-holding ResolvedSource class.
import { inspect } from "node:util";
import {
  DEFAULT_LIMITS,
  DENIED_HEADERS,
  HEADER_NAME,
  HEADER_VALUE,
  LIMIT_MAXIMA,
  MiravizError,
  PLAIN_HTTP_AUTH_MESSAGE,
  SOURCES_FILE,
  plainHttpRefused,
  sendsSecrets,
  type ConnectorType,
  type FetchLimits,
  type ResolvedSource,
  type SourceDef,
} from "@miraviz/core";
import { SECRET_ENV_PREFIX } from "./env.js";
import { preSourceError } from "./errors.js";
import { buildScrubber } from "./scrub.js";

export interface SourceInternals {
  /** Static + auth headers, lower-case names. */
  readonly headers: Readonly<Record<string, string>>;
  /** Replaces every secret value with "***". */
  readonly scrub: (text: string) => string;
}

let readInternals: (s: unknown) => SourceInternals | undefined;

class ResolvedSourceImpl implements ResolvedSource {
  readonly name: string;
  readonly type: ConnectorType;
  readonly flavor?: string;
  readonly url: URL;
  readonly limits: Readonly<FetchLimits>;
  readonly #headers: Record<string, string>;
  readonly #scrub: (text: string) => string;

  constructor(
    name: string,
    type: ConnectorType,
    flavor: string | undefined,
    url: URL,
    limits: Readonly<FetchLimits>,
    headers: Record<string, string>,
    secrets: string[],
  ) {
    this.name = name;
    this.type = type;
    if (flavor !== undefined) this.flavor = flavor;
    this.url = url;
    this.limits = limits;
    this.#headers = headers;
    this.#scrub = buildScrubber(secrets);
  }

  toJSON(): { name: string; type: ConnectorType } {
    return { name: this.name, type: this.type };
  }

  [inspect.custom](): { name: string; type: ConnectorType } {
    return { name: this.name, type: this.type };
  }

  static {
    // The accessor lives in module scope: the class exposes no static method that could reach the secrets.
    readInternals = (s: unknown): SourceInternals | undefined => {
      if (typeof s !== "object" || s === null || !(#headers in s)) return undefined;
      return { headers: s.#headers, scrub: s.#scrub };
    };
  }
}

/** Module-internal accessor for the HttpClient. Not exported from the package index. */
export function sourceInternals(s: ResolvedSource): SourceInternals {
  const i = readInternals(s);
  if (i === undefined) throw new TypeError("not a ResolvedSource created by resolveSource");
  return i;
}

const escapeToken = (t: string): string => t.replaceAll("~", "~0").replaceAll("/", "~1");

/** A config rule broken at resolve time (U1, A2-Q05): E_SOURCES_CONFIG pointing into the sources file. The message
 *  carries config names only, never a secret value. */
function configError(name: string, path: string, detail: string, suggestion: string): MiravizError {
  return new MiravizError("E_SOURCES_CONFIG", `${SOURCES_FILE}: ${name}: ${detail}`, {
    pointer: `/sources/${escapeToken(name)}${path}`,
    suggestion,
    file: SOURCES_FILE,
  });
}

/** Resolves one env-var name. `env` is `loadEnv(cwd)`: every `.env.local` name plus the MIRAVIZ_* process vars (U1). A
 *  name it lacks that has no MIRAVIZ_ prefix can only come from `.env.local`, so it breaks the allowlist rule
 *  (E_SOURCES_CONFIG); a missing MIRAVIZ_ name or an empty value is F_AUTH "env var X is not set". */
function envValue(
  env: Record<string, string>,
  source: string,
  path: string,
  envName: string,
): string {
  const v = Object.hasOwn(env, envName) ? env[envName] : undefined;
  if (v === undefined && !envName.startsWith(SECRET_ENV_PREFIX)) {
    throw configError(
      source,
      path,
      `env var ${envName} is not allowed: secrets come only from names defined in .env.local or from environment variables starting with ${SECRET_ENV_PREFIX}`,
      `define ${envName} in .env.local, or rename it to ${SECRET_ENV_PREFIX}${envName}`,
    );
  }
  if (v === undefined || v === "") throw preSourceError("F_AUTH", `env var ${envName} is not set`);
  return v;
}

/** Validates a header name (and, for static headers, its value) against the shared rules. */
function checkHeader(source: string, hn: string, seen: Set<string>): string {
  const lower = hn.toLowerCase();
  if (!HEADER_NAME.test(hn) || DENIED_HEADERS.has(lower) || seen.has(lower)) {
    throw preSourceError("F_QUERY", `${source}: header ${hn.slice(0, 64)} is not allowed`);
  }
  seen.add(lower);
  return lower;
}

/** U3 (D-141) and C3b review Q04 (D-144): a secret sent verbatim in a header (`headersEnv`, bearer token, API key)
 *  must be printable ASCII; else F_AUTH naming only the variable, never the value. */
function headerSafe(envName: string, value: string): void {
  if (!HEADER_VALUE.test(value)) {
    throw preSourceError(
      "F_AUTH",
      `env var ${envName} holds a value that is not a valid header value (printable ASCII only)`,
    );
  }
}

/** Resolves env-var names to values. Throws FetchError F_AUTH on a missing or empty variable, and MiravizError
 *  E_SOURCES_CONFIG on a config rule (U1 env allowlist, U1 plain http, A2-Q05 limits). `env` must come from loadEnv. */
export function resolveSource(
  name: string,
  def: SourceDef,
  env: Record<string, string>,
): ResolvedSource {
  let url: URL;
  try {
    url = new URL(def.url);
  } catch {
    throw preSourceError("F_QUERY", `${name}: invalid url`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw preSourceError("F_QUERY", `${name}: url must be http or https`);
  }
  if (url.username !== "" || url.password !== "") {
    throw preSourceError("F_QUERY", `${name}: url must not contain credentials`);
  }

  // U1 (D-140): credentials never travel over plain http to a non-loopback host.
  if (sendsSecrets(def) && plainHttpRefused(url)) {
    throw configError(
      name,
      "/url",
      PLAIN_HTTP_AUTH_MESSAGE,
      "use https:, or drop auth and headersEnv",
    );
  }

  // A2-Q05 (D-144): every limit is an integer in 1..LIMIT_MAXIMA (the schema's bounds, re-checked for direct callers).
  const limits = { ...DEFAULT_LIMITS } as Record<string, number>;
  for (const [k, v] of Object.entries(def.limits ?? {})) {
    if (v === undefined) continue; // an explicit undefined must not erase a default
    const max = Object.hasOwn(LIMIT_MAXIMA, k) ? LIMIT_MAXIMA[k as keyof FetchLimits] : undefined;
    if (max === undefined || !Number.isInteger(v) || (v as number) < 1 || (v as number) > max) {
      throw configError(
        name,
        `/limits/${escapeToken(k)}`,
        `limits.${k.slice(0, 64)} must be an integer from 1 to ${max ?? "?"}`,
        "fix the limit in miraviz.sources.json",
      );
    }
    limits[k] = v as number;
  }

  const secrets: string[] = [];
  const headers = Object.create(null) as Record<string, string>;
  const seen = new Set<string>();
  for (const [hn, hv] of Object.entries(def.headers ?? {})) {
    const lower = checkHeader(name, hn, seen);
    if (typeof hv !== "string" || !HEADER_VALUE.test(hv)) {
      throw preSourceError("F_QUERY", `${name}: header ${hn.slice(0, 64)} is not allowed`);
    }
    headers[lower] = hv;
  }
  // U3 (D-141): secret headers from env vars; same name rules, no name in both maps, values scrubbed like auth.
  for (const [hn, envName] of Object.entries(def.headersEnv ?? {})) {
    const lower = checkHeader(name, hn, seen);
    const value = envValue(env, name, `/headersEnv/${escapeToken(hn)}`, envName);
    headerSafe(envName, value);
    secrets.push(value);
    headers[lower] = value;
  }

  const auth = def.auth ?? { type: "none" as const };
  switch (auth.type) {
    case "none":
      break;
    case "basic": {
      const user = envValue(env, name, "/auth/userEnv", auth.userEnv);
      const pass = envValue(env, name, "/auth/passwordEnv", auth.passwordEnv);
      const b64 = Buffer.from(`${user}:${pass}`, "utf8").toString("base64");
      secrets.push(user, pass, b64);
      headers["authorization"] = `Basic ${b64}`;
      break;
    }
    case "bearer": {
      const token = envValue(env, name, "/auth/tokenEnv", auth.tokenEnv);
      headerSafe(auth.tokenEnv, token);
      secrets.push(token);
      headers["authorization"] = `Bearer ${token}`;
      break;
    }
    case "apikey": {
      if (def.type !== "elasticsearch") {
        throw preSourceError("F_AUTH", `${name}: apikey auth is only valid for elasticsearch`);
      }
      const key = envValue(env, name, "/auth/keyEnv", auth.keyEnv);
      headerSafe(auth.keyEnv, key);
      secrets.push(key);
      headers["authorization"] = `ApiKey ${key}`;
      break;
    }
    default:
      throw preSourceError("F_AUTH", `${name}: unsupported auth type`);
  }

  const flavor = "flavor" in def ? def.flavor : undefined;
  return new ResolvedSourceImpl(
    name,
    def.type,
    flavor,
    url,
    Object.freeze(limits as unknown as FetchLimits),
    headers,
    secrets,
  );
}

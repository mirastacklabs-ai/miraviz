// contracts §4, §5.2: resolveSource and the secret-holding ResolvedSource class.
import { inspect } from "node:util";
import {
  DEFAULT_LIMITS,
  type ConnectorType,
  type FetchLimits,
  type ResolvedSource,
  type SourceDef,
} from "@miraviz/core";
import { preSourceError } from "./errors.js";
import { buildScrubber } from "./scrub.js";

/** Lower-case names a source's static `headers` may never carry (§4), plus the client-owned transport headers. */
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

const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;
// eslint-disable-next-line no-control-regex
const BAD_HEADER_VALUE = /[\u0000-\u0008\u000a-\u001f\u007f]/;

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

function envValue(env: Record<string, string>, name: string): string {
  const v = Object.hasOwn(env, name) ? env[name] : undefined;
  if (v === undefined || v === "") throw preSourceError("F_AUTH", `env var ${name} is not set`);
  return v;
}

/** Resolves env-var names to values. Throws FetchError F_AUTH on a missing or empty variable. */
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

  const secrets: string[] = [];
  const headers = Object.create(null) as Record<string, string>;
  for (const [hn, hv] of Object.entries(def.headers ?? {})) {
    const lower = hn.toLowerCase();
    if (!HEADER_NAME.test(hn) || DENIED_HEADERS.has(lower) || BAD_HEADER_VALUE.test(hv)) {
      throw preSourceError("F_QUERY", `${name}: header ${hn.slice(0, 64)} is not allowed`);
    }
    headers[lower] = hv;
  }

  const auth = def.auth ?? { type: "none" as const };
  switch (auth.type) {
    case "none":
      break;
    case "basic": {
      const user = envValue(env, auth.userEnv);
      const pass = envValue(env, auth.passwordEnv);
      const b64 = Buffer.from(`${user}:${pass}`, "utf8").toString("base64");
      secrets.push(user, pass, b64);
      headers["authorization"] = `Basic ${b64}`;
      break;
    }
    case "bearer": {
      const token = envValue(env, auth.tokenEnv);
      secrets.push(token);
      headers["authorization"] = `Bearer ${token}`;
      break;
    }
    case "apikey": {
      if (def.type !== "elasticsearch") {
        throw preSourceError("F_AUTH", `${name}: apikey auth is only valid for elasticsearch`);
      }
      const key = envValue(env, auth.keyEnv);
      secrets.push(key);
      headers["authorization"] = `ApiKey ${key}`;
      break;
    }
    default:
      throw preSourceError("F_AUTH", `${name}: unsupported auth type`);
  }

  const limits = { ...DEFAULT_LIMITS } as Record<string, number>;
  for (const [k, v] of Object.entries(def.limits ?? {})) {
    if (v !== undefined) limits[k] = v as number; // an explicit undefined must not erase a default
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

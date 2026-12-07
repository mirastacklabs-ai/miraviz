// contracts §5.2: the shared HTTP client on Node's built-in fetch.
import {
  isFetchError,
  type FetchError,
  nullProtoRecord,
  type HttpClient,
  type HttpRequest,
  type HttpResponse,
  type ResolvedSource,
} from "@miraviz/core";
import { backendError, backendMessage, fetchError } from "./errors.js";
import { sourceInternals } from "./source.js";

type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

/** Cap on how much of an error body is read (only the first 300 chars are used). */
const ERROR_BODY_BYTES = 65536;
/** setTimeout fires immediately above 2^31-1 ms; cap so a huge limits.timeoutMs cannot disarm the timeout. */
const MAX_TIMER_MS = 2147483647;
/** Ceiling on the per-request timeout extension (pprof-http cpu captures are at most 60 s). */
const MAX_EXTRA_TIMEOUT_MS = 60_000;
/** A UTF-16 surrogate with no partner: encodeURIComponent would throw URIError on it. */
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const REQUEST_HEADERS = new Set(["accept", "content-type"]);

export interface SharedHttp {
  /** An HttpClient bound to `source`: adds its static and auth headers, applies its limits and queue. */
  client(source: ResolvedSource): HttpClient;
}

/** Builds the URL for a request: base path + encoded segments + sorted query. Throws F_QUERY ("invalid path"). */
export function buildUrl(source: ResolvedSource, req: HttpRequest): URL {
  for (const seg of req.path) {
    if (
      seg === "" ||
      seg === "." ||
      seg === ".." ||
      seg.includes("/") ||
      seg.includes("?") ||
      seg.includes("#") ||
      seg.includes("\\") ||
      LONE_SURROGATE.test(seg)
    ) {
      throw fetchError(source, "F_QUERY", `${source.name}: invalid path`);
    }
  }
  const url = new URL(source.url.href);
  const base = url.pathname.replace(/\/+$/, "");
  url.pathname = `${base}/${req.path.map(encodeURIComponent).join("/")}${req.trailingSlash === true ? "/" : ""}`;
  url.search = "";
  url.hash = "";
  const params = req.params ?? {};
  const keys = Object.keys(params).sort();
  if (keys.length > 0) {
    url.search = new URLSearchParams(
      keys.map((k): [string, string] => [k, params[k] as string]),
    ).toString();
  }
  return url;
}

class Semaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];
  constructor(private readonly max: number) {}

  async acquire(signal: AbortSignal): Promise<void> {
    if (signal.aborted) throw new Error("aborted");
    if (this.active < this.max) {
      this.active++;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const onAbort = (): void => {
        const i = this.waiters.indexOf(go);
        if (i >= 0) this.waiters.splice(i, 1);
        reject(new Error("aborted"));
      };
      const go = (): void => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      };
      this.waiters.push(go);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  release(): void {
    const next = this.waiters.shift();
    if (next)
      next(); // the slot passes to the waiter
    else this.active--;
  }
}

function hostOf(location: string | null, base: URL): string {
  if (location === null) return "an unknown host";
  try {
    return new URL(location, base).host;
  } catch {
    return "an unknown host";
  }
}

function reasonOf(e: unknown): string {
  const cause = (e as { cause?: unknown } | null)?.cause;
  const c = cause as { code?: unknown; message?: unknown } | undefined;
  if (c && typeof c.code === "string") return c.code;
  if (c && typeof c.message === "string") return c.message;
  return e instanceof Error ? e.message : String(e);
}

/** Reads a body stream, counting DECODED bytes (undici decompresses before this point). Throws `over()` past `max`
 *  when `strict`; otherwise stops quietly at `max` bytes. */
async function readBody(
  res: Response,
  max: number,
  strict: boolean,
  over: () => Error,
): Promise<Uint8Array> {
  if (res.body === null) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) {
        if (strict) throw over();
        chunks.push(value.subarray(0, value.byteLength - (total - max)));
        total = max;
        break;
      }
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

export function createSharedHttp(opts: { fetch?: FetchFn } = {}): SharedHttp {
  const doFetch: FetchFn = opts.fetch ?? ((url, init) => globalThis.fetch(url, init));
  const semaphores = new Map<string, Semaphore>();

  const semaphoreFor = (source: ResolvedSource): Semaphore => {
    let s = semaphores.get(source.name);
    if (s === undefined) {
      s = new Semaphore(
        Number.isFinite(source.limits.maxConcurrency)
          ? Math.max(1, Math.floor(source.limits.maxConcurrency))
          : 1,
      );
      semaphores.set(source.name, s);
    }
    return s;
  };

  /** One request's deadline (A-Q02, D-143): armed BEFORE the concurrency queue, so time spent waiting for a slot counts
   *  against timeoutMs, and a request still queued at the deadline fails with F_TIMEOUT. */
  interface Deadline {
    readonly signal: AbortSignal;
    readonly timeoutMs: number;
    timedOut(): boolean;
  }

  async function run(
    source: ResolvedSource,
    req: HttpRequest,
    signal: AbortSignal,
    deadline: Deadline,
  ): Promise<HttpResponse> {
    const { headers: staticHeaders } = sourceInternals(source);
    const url = buildUrl(source, req);
    const headers: Record<string, string> = { ...staticHeaders };
    for (const [k, v] of Object.entries(req.headers ?? {})) {
      const lower = k.toLowerCase();
      if (!REQUEST_HEADERS.has(lower)) {
        throw fetchError(source, "F_QUERY", `${source.name}: request header ${k} is not allowed`);
      }
      headers[lower] = v;
    }

    const { timeoutMs } = deadline;
    const maxResponseBytes =
      req.maxBytes === undefined
        ? source.limits.maxResponseBytes
        : Math.min(source.limits.maxResponseBytes, Math.max(0, req.maxBytes));

    try {
      const init: RequestInit = {
        method: req.method,
        headers,
        redirect: "manual",
        signal: deadline.signal,
      };
      if (req.body !== undefined && req.method === "POST")
        init.body = req.body as NonNullable<RequestInit["body"]>;
      const res = await doFetch(url.href, init);

      const status = res.status;
      if (status >= 300 && status < 400) {
        await res.body?.cancel().catch(() => undefined);
        throw fetchError(
          source,
          "F_UNREACHABLE",
          `${source.name}: redirect to ${hostOf(res.headers.get("location"), url)} not followed`,
          status,
        );
      }
      if (status >= 400 || status < 200) {
        const body = await readBody(res, ERROR_BODY_BYTES, false, () => new Error("unreachable"));
        throw mapStatus(source, status, body, timeoutMs);
      }

      const declared = res.headers.get("content-encoding");
      const len = Number(res.headers.get("content-length"));
      if (
        (declared === null || declared === "identity") &&
        Number.isFinite(len) &&
        len > maxResponseBytes
      ) {
        await res.body?.cancel().catch(() => undefined);
        throw fetchError(
          source,
          "F_LIMIT",
          `${source.name}: response exceeds ${maxResponseBytes} bytes`,
          status,
        );
      }
      const body = await readBody(res, maxResponseBytes, true, () =>
        fetchError(
          source,
          "F_LIMIT",
          `${source.name}: response exceeds ${maxResponseBytes} bytes`,
          status,
        ),
      );
      const outHeaders = nullProtoRecord([...res.headers.entries()]);
      return { status, headers: outHeaders, body };
    } catch (e) {
      if (isFetchError(e)) throw e;
      if (deadline.timedOut()) {
        throw fetchError(source, "F_TIMEOUT", `${source.name}: no response within ${timeoutMs} ms`);
      }
      if (signal.aborted) {
        throw fetchError(source, "F_UNREACHABLE", `${source.name}: request aborted`);
      }
      throw fetchError(
        source,
        "F_UNREACHABLE",
        `${source.name}: cannot reach ${source.url.host}: ${reasonOf(e)}`,
      );
    }
  }

  return {
    client(source: ResolvedSource): HttpClient {
      sourceInternals(source); // reject foreign objects early
      return {
        async request(req: HttpRequest, signal: AbortSignal): Promise<HttpResponse> {
          buildUrl(source, req); // fail on a bad path before queueing; nothing is sent
          const sem = semaphoreFor(source);
          const extra =
            req.extraTimeoutMs !== undefined && Number.isFinite(req.extraTimeoutMs)
              ? Math.min(MAX_EXTRA_TIMEOUT_MS, Math.max(0, req.extraTimeoutMs))
              : 0;
          const timeoutMs = source.limits.timeoutMs + extra;
          const controller = new AbortController();
          let timedOut = false;
          const timer = setTimeout(
            () => {
              timedOut = true;
              controller.abort();
            },
            Math.min(timeoutMs, MAX_TIMER_MS),
          );
          const onAbort = (): void => controller.abort();
          signal.addEventListener("abort", onAbort, { once: true });
          if (signal.aborted) controller.abort();
          const deadline: Deadline = {
            signal: controller.signal,
            timeoutMs,
            timedOut: () => timedOut,
          };
          try {
            try {
              await sem.acquire(controller.signal);
            } catch {
              throw timedOut
                ? fetchError(
                    source,
                    "F_TIMEOUT",
                    `${source.name}: no response within ${timeoutMs} ms (queued behind ${source.limits.maxConcurrency} requests)`,
                  )
                : fetchError(source, "F_UNREACHABLE", `${source.name}: request aborted`);
            }
            try {
              return await run(source, req, signal, deadline);
            } finally {
              sem.release();
            }
          } finally {
            clearTimeout(timer);
            signal.removeEventListener("abort", onAbort);
          }
        },
      };
    },
  };
}

/** §5.2.2 status table. */
function mapStatus(
  source: ResolvedSource,
  status: number,
  body: Uint8Array,
  timeoutMs: number,
): FetchError {
  if (status === 401 || status === 403) {
    return fetchError(
      source,
      "F_AUTH",
      `${source.name}: authentication failed (${status})`,
      status,
    );
  }
  if (status === 504) {
    return fetchError(
      source,
      "F_TIMEOUT",
      `${source.name}: no response within ${timeoutMs} ms`,
      status,
    );
  }
  if (status === 502 || status === 503) {
    return fetchError(
      source,
      "F_UNREACHABLE",
      `${source.name}: cannot reach ${source.url.host}: HTTP ${status}`,
      status,
    );
  }
  if (status === 408) {
    return fetchError(
      source,
      "F_TIMEOUT",
      `${source.name}: ${withConnectCode(body, `request timed out (HTTP 408)`)}`,
      status,
    );
  }
  if (status === 429) {
    return fetchError(
      source,
      "F_LIMIT",
      `${source.name}: rate limited or over capacity: ${withConnectCode(body, "HTTP 429")}`,
      status,
    );
  }
  const msg = backendMessage(body);
  return backendError(source, msg === "" ? `HTTP ${status}` : msg, status);
}

/** D-116: a Connect error body is `{"code":"resource_exhausted","message":"..."}`; the code prefixes the message.
 *  Anything else falls back to the backend message, or `fallback` when the body is empty. */
function withConnectCode(body: Uint8Array, fallback: string): string {
  const msg = backendMessage(body);
  try {
    const j = JSON.parse(new TextDecoder("utf-8").decode(body)) as Record<string, unknown>;
    const code = j["code"];
    if (typeof code === "string" && /^[a-z_]{1,32}$/.test(code)) {
      return msg === "" ? code : `${code}: ${msg}`;
    }
  } catch {
    /* not JSON */
  }
  return msg === "" ? fallback : msg;
}

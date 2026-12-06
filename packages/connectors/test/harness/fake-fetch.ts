// Recorded-fixture harness for connector tests (no network, ever).
//
// A fixture is JSON: { "interactions": [ { "request": {...}, "response": {...} } ] }. `createFakeFetch(fixture)` returns
// a `fetch` replacement to inject into `createSharedHttp({ fetch })`. Each call is matched against the first unconsumed
// interaction whose method, path, query and body agree; the matched interaction then checks request headers.
// A call that matches nothing records a mismatch, throws, and makes `assertDone()` fail with the reasons, so a
// swallowed error inside a connector cannot hide a wrong request.
//
// request:  { method, path, query?, headers?, body? | bodyJson? | bodyForm? }
//   path     the full URL path including the source's prefix, already percent-encoded
//   query    exact record (order-insensitive; the client sorts keys anyway)
//   headers  SUBSET check, case-insensitive names. `authorization` is NOT compared unless the fixture lists it
//            (fixtures must use obviously fake tokens, never real secrets); the cookie/host-style headers likewise.
//   body     exact text; bodyJson: parsed deep-equal; bodyForm: application/x-www-form-urlencoded as a record
// response: { status?, headers?, body? | bodyJson? | bodyBase64? | bodyRepeat?: {text,count}, gzip?, chunkSize?,
//             delayMs?, networkError? }
//   gzip         compress the body and set content-encoding; the fake then DECODES it again exactly as undici does,
//                so the client sees decompressed bytes (this is what makes decompressed-size caps testable)
//   chunkSize    deliver the (decoded) body in chunks of this many bytes
//   chunkDelayMs wait this long (abort-aware) before delivering each chunk: drives mid-body timeout tests
//   delayMs      wait before answering (abort-aware): drives timeout tests
//   networkError e.g. "ECONNREFUSED": reject like undici ("fetch failed" with cause.code)
//   3xx          set status 301/302/307 and headers.location
import { gunzipSync, gzipSync } from "node:zlib";
import { isDeepStrictEqual } from "node:util";
import { DENIED_HEADERS } from "../../src/source.js";

export interface FixtureRequest {
  method: "GET" | "POST";
  path: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  body?: string;
  bodyJson?: unknown;
  bodyForm?: Record<string, string>;
}
export interface FixtureResponse {
  status?: number;
  headers?: Record<string, string>;
  body?: string;
  bodyJson?: unknown;
  bodyBase64?: string;
  bodyRepeat?: { text: string; count: number };
  gzip?: boolean;
  chunkSize?: number;
  chunkDelayMs?: number;
  delayMs?: number;
  networkError?: string;
}
export interface Interaction {
  request: FixtureRequest;
  response: FixtureResponse;
}
export interface Fixture {
  name?: string;
  interactions: Interaction[];
}
export interface RecordedCall {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: string | undefined;
  redirect: string | undefined;
}
export interface FakeFetch {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  calls: RecordedCall[];
  /** Throws if any request mismatched or any interaction was never used. */
  assertDone(): void;
}

const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|[a-z0-9.-]+\.(test|example|invalid))(:\d+)?$/i;

function normHeaders(h: RequestInit["headers"] | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (h === undefined) return out;
  for (const [k, v] of new Headers(h).entries()) out[k.toLowerCase()] = v;
  return out;
}

function bodyText(b: RequestInit["body"] | undefined): string | undefined {
  if (b === undefined || b === null) return undefined;
  if (typeof b === "string") return b;
  if (b instanceof Uint8Array) return new TextDecoder().decode(b);
  throw new Error("fake fetch: unsupported body type");
}

function sortedQuery(url: URL): Record<string, string> {
  const q: Record<string, string> = {};
  for (const k of [...new Set(url.searchParams.keys())].sort())
    q[k] = url.searchParams.get(k) as string;
  return q;
}

/** Explains why `call` does not satisfy `req`'s method/path/query/body ("" when it does). */
function coreMismatch(req: FixtureRequest, call: RecordedCall): string {
  if (req.method !== call.method) return `method ${call.method} != ${req.method}`;
  if (req.path !== call.url.pathname) return `path ${call.url.pathname} != ${req.path}`;
  const q = sortedQuery(call.url);
  const want = Object.fromEntries(
    Object.entries(req.query ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)),
  );
  if (!isDeepStrictEqual(q, want)) return `query ${JSON.stringify(q)} != ${JSON.stringify(want)}`;
  if (req.body !== undefined && req.body !== call.body) return `body ${call.body} != ${req.body}`;
  if (req.bodyJson !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(call.body ?? "");
    } catch {
      return `body is not JSON: ${call.body}`;
    }
    if (!isDeepStrictEqual(parsed, req.bodyJson))
      return `bodyJson ${call.body} != ${JSON.stringify(req.bodyJson)}`;
  }
  if (req.bodyForm !== undefined) {
    const form = Object.fromEntries(new URLSearchParams(call.body ?? "").entries());
    if (!isDeepStrictEqual(form, req.bodyForm))
      return `bodyForm ${JSON.stringify(form)} != ${JSON.stringify(req.bodyForm)}`;
  }
  if (
    req.body === undefined &&
    req.bodyJson === undefined &&
    req.bodyForm === undefined &&
    call.body !== undefined &&
    call.body !== ""
  ) {
    return `unexpected body ${call.body}`;
  }
  return "";
}

/** Headers whose values never appear in a diff message: they may carry a real secret. */
const SECRET_HEADERS = new Set([
  "authorization",
  "cookie",
  "proxy-authorization",
  "x-api-key",
  ...DENIED_HEADERS,
]);

function headerMismatch(req: FixtureRequest, call: RecordedCall): string {
  for (const [k, v] of Object.entries(req.headers ?? {})) {
    const lower = k.toLowerCase();
    if (call.headers[lower] !== v) {
      return SECRET_HEADERS.has(lower)
        ? `header ${k} (differs)`
        : `header ${k}: ${call.headers[lower]} != ${v}`;
    }
  }
  return "";
}

function buildBody(r: FixtureResponse): Uint8Array {
  let raw: Uint8Array;
  if (r.bodyBase64 !== undefined) raw = Buffer.from(r.bodyBase64, "base64");
  else if (r.bodyRepeat !== undefined)
    raw = Buffer.from(r.bodyRepeat.text.repeat(r.bodyRepeat.count));
  else if (r.bodyJson !== undefined) raw = Buffer.from(JSON.stringify(r.bodyJson));
  else raw = Buffer.from(r.body ?? "");
  return raw;
}

function delay(ms: number, signal: AbortSignal | null | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    const onAbort = (): void => {
      clearTimeout(t);
      reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    };
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function createFakeFetch(fixture: Fixture): FakeFetch {
  const pending = [...fixture.interactions];
  const calls: RecordedCall[] = [];
  const mismatches: string[] = [];

  const fetchFn = async (urlStr: string, init: RequestInit): Promise<Response> => {
    const url = new URL(urlStr);
    if (!ALLOWED_HOSTS.test(url.host)) {
      const m = `fake fetch: refusing non-test host ${url.host}`;
      mismatches.push(m);
      throw new Error(m);
    }
    const call: RecordedCall = {
      method: init.method ?? "GET",
      url,
      headers: normHeaders(init.headers),
      body: bodyText(init.body),
      redirect: init.redirect,
    };
    calls.push(call);
    if (init.redirect !== "manual") {
      const m = `redirect must be "manual", got ${String(init.redirect)}`;
      mismatches.push(m);
      throw new Error(m);
    }

    const reasons: string[] = [];
    let idx = -1;
    for (let i = 0; i < pending.length; i++) {
      const why = coreMismatch((pending[i] as Interaction).request, call);
      if (why === "") {
        idx = i;
        break;
      }
      reasons.push(why);
    }
    if (idx < 0) {
      const m = `unexpected request ${call.method} ${url.pathname}${url.search}: ${reasons[0] ?? "no interactions left"}`;
      mismatches.push(m);
      throw new Error(m);
    }
    const it = pending[idx] as Interaction;
    const hdr = headerMismatch(it.request, call);
    if (hdr !== "") {
      const m = `${call.method} ${url.pathname}: ${hdr}`;
      mismatches.push(m);
      throw new Error(m);
    }
    pending.splice(idx, 1);

    const r = it.response;
    if (r.delayMs !== undefined) await delay(r.delayMs, init.signal);
    if (r.networkError !== undefined) {
      throw new TypeError("fetch failed", {
        cause: Object.assign(new Error(r.networkError), { code: r.networkError }),
      });
    }
    const headers: Record<string, string> = { ...(r.headers ?? {}) };
    let wire = buildBody(r);
    if (r.gzip) {
      wire = gzipSync(wire);
      headers["content-encoding"] = "gzip";
    }
    // undici decodes content-encoding before the body reaches the caller; do the same.
    const decoded: Uint8Array = r.gzip ? gunzipSync(wire) : wire;
    const size = r.chunkSize ?? decoded.byteLength;
    const signal = init.signal;
    let off = 0;
    const stream = new ReadableStream<Uint8Array>({
      async pull(ctrl) {
        if (signal?.aborted) {
          ctrl.error(Object.assign(new Error("aborted"), { name: "AbortError" }));
          return;
        }
        if (off >= decoded.byteLength) {
          ctrl.close();
          return;
        }
        if (r.chunkDelayMs !== undefined) {
          try {
            await delay(r.chunkDelayMs, signal);
          } catch (e) {
            ctrl.error(e);
            return;
          }
        }
        ctrl.enqueue(decoded.subarray(off, off + size));
        off += size;
        // let consumers interleave with other work between chunks
        await Promise.resolve();
      },
    });
    const status = r.status ?? 200;
    const nullBody = status === 204 || status === 304;
    return new Response(nullBody ? null : stream, { status, headers });
  };

  return {
    fetch: fetchFn,
    calls,
    assertDone(): void {
      const problems = [...mismatches];
      for (const p of pending)
        problems.push(`interaction never used: ${p.request.method} ${p.request.path}`);
      if (problems.length > 0)
        throw new Error(`fixture "${fixture.name ?? ""}":\n  ${problems.join("\n  ")}`);
    },
  };
}

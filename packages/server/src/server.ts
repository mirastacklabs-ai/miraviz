// contracts §5.11, §10: the live server. Loopback only (D-06), one session token per process, Host/Origin checks
// against DNS rebinding, and only the spec's own queries run (the page sends a range and source names, nothing else).
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import {
  CSP_LIVE,
  ERROR_CODES,
  MiravizError,
  canonicalJson,
  isFetchError,
  isMiravizError,
  parseJsonStrict,
  sanitizeText,
  type DiagnosticCode,
  type LiveServer,
  type LiveServerOptions,
  type PanelRequest,
  type StartLiveServerFn,
} from "@miraviz/core";

const HOST = "127.0.0.1";
const MAX_BODY_BYTES = 4096;
const DEFAULT_MAX_RESPONSE_BYTES = 33554432; // 32 MiB
const PANEL_ROUTE = /^\/api\/panels\/([^/]+)\/data$/;
const BODY_KEYS = new Set(["from", "to", "source"]);

const COMMON_HEADERS: OutgoingHttpHeaders = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  // The page has a state-changing button ("Save snapshot"): never render it inside another site's frame.
  "X-Frame-Options": "DENY",
};

/** Requests whose body was read to the end; a failure answered before that closes the connection (no body drain). */
const bodyRead = new WeakSet<IncomingMessage>();

const sha256 = (s: string): Buffer => createHash("sha256").update(s, "utf8").digest();

/** All values of a header, from the raw list (so duplicates are seen, not merged or dropped). */
function headerValues(req: IncomingMessage, name: string): string[] {
  const out: string[] = [];
  const raw = req.rawHeaders;
  for (let i = 0; i + 1 < raw.length; i += 2) {
    if ((raw[i] as string).toLowerCase() === name) out.push(raw[i + 1] as string);
  }
  return out;
}

class HttpFailure {
  constructor(
    readonly status: number,
    readonly code: DiagnosticCode,
    readonly message: string,
    readonly headers: OutgoingHttpHeaders = {},
  ) {}
}

const fail = (
  status: number,
  code: DiagnosticCode,
  message: string,
  headers?: OutgoingHttpHeaders,
): HttpFailure => new HttpFailure(status, code, message, headers);

const notFound = (): HttpFailure => fail(404, "E_NOT_FOUND", "not found");
const methodNotAllowed = (allow: string): HttpFailure =>
  fail(405, "E_REQUEST", "method not allowed", { Allow: allow });

/** Maps anything a session call throws to a status and a sanitized, secret-free message (§10.3). */
function failureFrom(e: unknown): HttpFailure {
  if (e instanceof HttpFailure) return e;
  if (isFetchError(e)) {
    return fail(ERROR_CODES[e.code]?.http ?? 502, e.code, sanitizeText(e.message, 300));
  }
  if (isMiravizError(e) && e.diagnostics[0] !== undefined) {
    const d = e.diagnostics[0];
    const info = ERROR_CODES[d.code];
    const status = d.code === "E_INTERNAL" ? 500 : (info?.http ?? 422);
    const message = d.code === "E_INTERNAL" ? "internal error" : sanitizeText(d.message, 300);
    return fail(status, d.code, message);
  }
  return fail(500, "E_INTERNAL", "internal error");
}

/** Reads at most `max` bytes; null when the body is larger (the rest is discarded). */
export function readBody(req: IncomingMessage, max: number): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    req.on("data", (c: Buffer) => {
      if (over) return;
      size += c.byteLength;
      if (size > max) {
        over = true;
        chunks.length = 0;
        resolve(null);
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (!over) resolve(Buffer.concat(chunks));
    });
    req.on("error", reject);
    // A client that disconnects mid-body must not leave this promise pending.
    const gone = (): void => {
      if (!req.complete && !over) reject(new Error("request aborted"));
    };
    req.on("aborted", gone);
    req.on("close", gone);
  });
}

function isJsonContentType(v: string): boolean {
  const [type, ...params] = v.split(";").map((s) => s.trim().toLowerCase());
  if (type !== "application/json") return false;
  return params.every((p) => p === "" || p === "charset=utf-8" || p === 'charset="utf-8"');
}

export const startLiveServer: StartLiveServerFn = async (
  opts: LiveServerOptions,
): Promise<LiveServer> => {
  const { session } = opts;
  const requestedPort = opts.port ?? 0;
  if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) {
    throw new MiravizError("E_USAGE", "port must be an integer 0..65535", {
      suggestion: "run miraviz serve --help",
    });
  }
  const maxResponseBytes = opts.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  const log = opts.log ?? ((line: string) => void process.stderr.write(`${line}\n`));
  const token = randomBytes(32).toString("base64url");
  const tokenHash = sha256(token);
  const panelIds = new Set(session.spec.panels.map((p) => p.id));
  let port = 0;

  /** Constant-time: both sides are hashed to equal length first. */
  const tokenOk = (given: string | undefined): boolean =>
    given !== undefined && given !== "" && timingSafeEqual(sha256(given), tokenHash);

  const allowedHosts = (): Set<string> => new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const allowedOrigins = (): Set<string> =>
    new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);

  function send(
    res: ServerResponse,
    status: number,
    body: string | Buffer,
    headers: OutgoingHttpHeaders,
  ): void {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.writeHead(status, {
      ...COMMON_HEADERS,
      ...headers,
      "Content-Length": Buffer.byteLength(body),
    });
    res.end(body);
  }
  const sendJson = (
    res: ServerResponse,
    status: number,
    body: string,
    extra: OutgoingHttpHeaders = {},
  ): void =>
    send(res, status, body, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Security-Policy": "default-src 'none'",
      ...extra,
    });
  const sendFailure = (
    res: ServerResponse,
    f: HttpFailure,
    extra: OutgoingHttpHeaders = {},
  ): void =>
    sendJson(res, f.status, canonicalJson({ error: { code: f.code, message: f.message } }), {
      ...f.headers,
      ...extra,
    });

  async function api(
    req: IncomingMessage,
    res: ServerResponse,
    call: (body: PanelRequest, signal: AbortSignal) => Promise<unknown>,
  ): Promise<void> {
    // 5
    const types = headerValues(req, "content-type");
    if (types.length !== 1 || !isJsonContentType(types[0] as string)) {
      throw fail(415, "E_REQUEST", "content type must be application/json");
    }
    // 6
    const tooLarge = (): HttpFailure =>
      fail(413, "E_REQUEST", `request body exceeds ${MAX_BODY_BYTES} bytes`, {
        Connection: "close",
      });
    const lengths = headerValues(req, "content-length");
    if (lengths.some((l) => !/^\d+$/.test(l.trim()) || Number(l) > MAX_BODY_BYTES))
      throw tooLarge();
    const bytes = await readBody(req, MAX_BODY_BYTES);
    if (bytes === null) throw tooLarge();
    bodyRead.add(req);
    // 7
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw fail(400, "E_REQUEST", "request body is not valid UTF-8");
    }
    const parsed = parseJsonStrict(text);
    if (parsed.issues.length > 0) {
      throw fail(
        400,
        "E_REQUEST",
        parsed.issues.some((i) => i.kind === "duplicate")
          ? "request body has a duplicate key"
          : "request body is not valid JSON",
      );
    }
    const body = parsed.value;
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      throw fail(400, "E_REQUEST", "request body must be a JSON object");
    }
    if (Object.keys(body).some((k) => !BODY_KEYS.has(k))) {
      throw fail(400, "E_REQUEST", "request body may only contain from, to and source");
    }
    // 8–11 run in the session (they need the spec, the sources config and the clock), before any fetch.
    const ac = new AbortController();
    res.on("close", () => {
      if (!res.writableFinished) ac.abort();
    });
    let result: unknown;
    try {
      result = await call(body as PanelRequest, ac.signal);
    } catch (e) {
      // A-Q01: whatever failed, nothing the call started may keep running (fetches, writes).
      ac.abort();
      throw e;
    }
    let json: string;
    try {
      json = canonicalJson(result);
    } catch {
      throw fail(500, "E_INTERNAL", "internal error");
    }
    if (Buffer.byteLength(json) > maxResponseBytes) {
      throw fail(502, "F_LIMIT", `response exceeds ${maxResponseBytes} bytes`);
    }
    sendJson(res, 200, json);
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const rawUrl = req.url ?? "";
    const q = rawUrl.indexOf("?");
    const path = q === -1 ? rawUrl : rawUrl.slice(0, q);
    const query = q === -1 ? "" : rawUrl.slice(q + 1);
    const method = req.method ?? "";

    // 1: Host (DNS rebinding)
    const hosts = headerValues(req, "host");
    if (hosts.length !== 1 || !allowedHosts().has((hosts[0] as string).toLowerCase())) {
      throw fail(403, "E_HOST", "host or origin not allowed");
    }
    // 2: Origin, when present
    const origins = headerValues(req, "origin");
    if (
      origins.length > 1 ||
      (origins.length === 1 && !allowedOrigins().has((origins[0] as string).toLowerCase()))
    ) {
      throw fail(403, "E_HOST", "host or origin not allowed");
    }
    // 3: token: the header for /api/*, the query string elsewhere (an API query-string token is ignored)
    const isApi = path === "/api" || path.startsWith("/api/");
    let given: string | undefined;
    if (isApi) {
      const h = headerValues(req, "x-miraviz-token");
      given = h.length === 1 ? h[0] : undefined;
    } else {
      const all = new URLSearchParams(query).getAll("token");
      given = all.length === 1 ? all[0] : undefined;
    }
    if (!tokenOk(given)) throw fail(401, "E_TOKEN", "missing or invalid session token");

    // 4: route, method, panel id
    if (path === "/") {
      if (method !== "GET") throw methodNotAllowed("GET");
      send(res, 200, session.liveHtml(), {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": CSP_LIVE,
      });
      return;
    }
    if (path === "/api/snapshot") {
      if (method !== "POST") throw methodNotAllowed("POST");
      await api(req, res, async (body, signal) => ({
        ok: true,
        files: (await session.saveSnapshot(body, signal)).files,
      }));
      return;
    }
    const m = PANEL_ROUTE.exec(path);
    if (m !== null) {
      if (method !== "POST") throw methodNotAllowed("POST");
      let id: string;
      try {
        id = decodeURIComponent(m[1] as string);
      } catch {
        throw notFound();
      }
      if (!panelIds.has(id)) throw notFound();
      await api(req, res, (body, signal) => session.panel(id, body, signal));
      return;
    }
    throw notFound();
  }

  const server = createServer(
    {
      requireHostHeader: false,
      headersTimeout: 10_000,
      requestTimeout: 30_000,
      maxHeaderSize: 16384,
    },
    (req, res) => {
      const t0 = performance.now();
      const rawUrl = req.url ?? "";
      const q = rawUrl.indexOf("?");
      const shownPath = sanitizeText(q === -1 ? rawUrl : rawUrl.slice(0, q), 256);
      const shownMethod = sanitizeText(req.method ?? "", 16);
      let logged = false;
      const done = (): void => {
        if (logged) return;
        logged = true;
        const status = res.headersSent ? res.statusCode : 499;
        try {
          log(`${shownMethod} ${shownPath} ${status} ${Math.round(performance.now() - t0)}ms`);
        } catch {
          // a failing log sink must not take the server down
        }
      };
      res.on("finish", done);
      res.on("close", done);
      handle(req, res).catch((e: unknown) => {
        const f = failureFrom(e);
        // A failure before the body was read closes the connection instead of draining the body.
        if (bodyRead.has(req)) sendFailure(res, f);
        else sendFailure(res, f, { Connection: "close" });
      });
    },
  );
  server.on("clientError", (_err, socket) => {
    if (socket.writable)
      socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    else socket.destroy();
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (e: NodeJS.ErrnoException): void => {
      server.off("listening", onListening);
      if (e.code === "EADDRINUSE") {
        reject(
          new MiravizError("E_USAGE", `port ${requestedPort} is in use`, {
            suggestion: "choose another --port or omit it for a random port",
          }),
        );
      } else if (e.code === "EACCES") {
        reject(
          new MiravizError("E_USAGE", `port ${requestedPort} is not allowed`, {
            suggestion: "choose a port in 1024..65535",
          }),
        );
      } else {
        reject(
          new MiravizError("E_INTERNAL", `cannot start the live server: ${e.code ?? "error"}`),
        );
      }
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen({ host: HOST, port: requestedPort, exclusive: true });
  });
  port = (server.address() as AddressInfo).port;

  let closing: Promise<void> | undefined;
  return {
    url: `http://${HOST}:${port}/?token=${token}`,
    port,
    close: () =>
      (closing ??= new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      })),
  };
};

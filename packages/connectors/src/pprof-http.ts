// contracts §5.2.3: the `pprof-http` connector (Go net/http/pprof). Timeless: no range, no time params.
// GET /debug/pprof/<profile> (`url` is the base without /debug/pprof). cpu adds `seconds` (integer 1-60, default 10)
// and extends this request's timeout to timeoutMs + seconds x 1000. Parsed as `pprof` (gzip or raw).
// Probe: GET /debug/pprof/ (trailing slash; without it Go redirects), ok only on the pprof index page.
import type {
  Connector,
  ConnectorRequest,
  ConnectorResult,
  HttpClient,
  ProbeResult,
  ResolvedSource,
} from "@miraviz/core";
import { fetchError } from "./errors.js";
import { ERROR_SNIFF_BYTES, isObj, parsePprofBody, runProbe } from "./shared.js";

const PROFILES = new Set(["cpu", "heap", "allocs", "goroutine", "mutex", "block"]);
const DEFAULT_SECONDS = 10;
const MAX_SECONDS = 60;
/** Go's cpu profile endpoint is `profile`; every other type is its own name. */
const pathOf = (profile: string): string => (profile === "cpu" ? "profile" : profile);

export const pprofHttpConnector: Connector = {
  type: "pprof-http",
  timeless: true,

  async fetch(req: ConnectorRequest): Promise<ConnectorResult> {
    const { source, query, limits, http, signal } = req;
    if (!isObj(query)) {
      throw fetchError(source, "F_QUERY", `${source.name}: pprof-http query must be an object`);
    }
    const { profile, seconds } = query as { profile?: unknown; seconds?: unknown };
    if (typeof profile !== "string" || !PROFILES.has(profile)) {
      throw fetchError(
        source,
        "F_QUERY",
        `${source.name}: pprof-http profile must be one of cpu, heap, allocs, goroutine, mutex, block`,
      );
    }
    if (seconds !== undefined && profile !== "cpu") {
      throw fetchError(source, "F_QUERY", `${source.name}: pprof-http seconds applies only to cpu`);
    }
    let secs = 0;
    if (profile === "cpu") {
      secs = seconds === undefined ? DEFAULT_SECONDS : (seconds as number);
      if (typeof secs !== "number" || !Number.isInteger(secs) || secs < 1 || secs > MAX_SECONDS) {
        throw fetchError(
          source,
          "F_QUERY",
          `${source.name}: pprof-http seconds must be an integer from 1 to ${MAX_SECONDS}`,
        );
      }
    }
    const res = await http.request(
      {
        method: "GET",
        path: ["debug", "pprof", pathOf(profile)],
        ...(profile === "cpu"
          ? { params: { seconds: String(secs) }, extraTimeoutMs: secs * 1000 }
          : {}),
        headers: { accept: "application/octet-stream" },
      },
      signal,
    );
    return parsePprofBody(source, res.body, limits);
  },

  probe(source: ResolvedSource, http: HttpClient, signal: AbortSignal): Promise<ProbeResult> {
    return runProbe(
      source,
      http,
      signal,
      { method: "GET", path: ["debug", "pprof"], trailingSlash: true },
      (body) => {
        if (body.byteLength > ERROR_SNIFF_BYTES) return false;
        const t = new TextDecoder().decode(body);
        return t.includes("/debug/pprof/") && t.includes("goroutine") && t.includes("heap");
      },
      "not a Go pprof endpoint",
    );
  },
};

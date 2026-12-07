// P9: `miraviz serve --live` (contracts §9) with the real html, themes, server and connector runtime; fake
// connectors and backends only (no network beyond 127.0.0.1).
import { EventEmitter } from "node:events";
import { request as httpRequest } from "node:http";
import { connect, createServer } from "node:net";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CSP_LIVE } from "@miraviz/core";
import type { Connector, ConnectorType, Dataset, PipelineDeps } from "@miraviz/core";
import { run } from "../src/index.js";
import { waitForSignal } from "../src/serve-cmd.js";

const SECRET = "tok-s3cr3t-value-123";
const NONE = { truncated: false, hits: [] };
let cwd: string;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "miraviz-p9-cli-"));
});
afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(cwd, { recursive: true, force: true });
});

const SOURCES = {
  sources: {
    prom: {
      type: "prometheus",
      url: "https://prom.test",
      auth: { type: "bearer", tokenEnv: "MIRAVIZ_PROM_TOKEN" },
      headers: { "X-Scope-OrgID": "tenant-a" },
    },
    "prom-two": { type: "prometheus", url: "http://prom2.test" },
  },
};
const SPEC = {
  version: "1",
  title: "T",
  ask: "A",
  time: { from: "now-1h", to: "now" },
  data: { latency: { source: "prom", query: { expr: "up" } } },
  panels: [
    { id: "p1", title: "P", intent: "trend", data: "latency", chart: "line", rationale: "r" },
  ],
};
function put(rel: string, content: unknown): void {
  const full = join(cwd, rel);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, typeof content === "string" ? content : JSON.stringify(content));
}

const metric: Dataset = {
  kind: "metric",
  series: [{ labels: { job: "api" }, points: [[1000, 1]] }],
  meta: { type: "gauge" },
  truncation: NONE,
};

/** A prometheus connector that goes through the real shared HTTP client (auth headers, scrubbing, limits). */
const promConnector: Connector = {
  type: "prometheus",
  timeless: false,
  fetch: async (req) => {
    await req.http.request({ method: "GET", path: ["api", "v1", "query_range"] }, req.signal);
    return { dataset: metric, format: "prometheus-matrix", truncation: NONE };
  },
  probe: async () => {
    throw new Error("unused");
  },
};

/** Fake stages that are not wired in the CLI yet (transform, echarts); html and themes stay real. */
const fakeStages: Partial<PipelineDeps> = {
  transform: {
    apply: (input) => ({ ok: true, output: input, steps: [] }),
    shapeOf: () => {
      throw new Error("unused");
    },
    downsample: (x) => x,
  },
  echarts: {
    buildOption: (i) => ({
      animation: false,
      series: i.inputs.map((x, k) => ({
        id: `s${k}`,
        name: x.dataId,
        data: x.data.kind === "metric" ? (x.data.series[0]?.points ?? []) : [],
      })),
    }),
    renderSvg: () => "",
  },
};

interface Started {
  code: Promise<number>;
  out: () => string;
  err: () => string;
  stop: () => void;
  opened: string[];
}

function start(
  argv: string[],
  opts: { fetch?: typeof globalThis.fetch; realStages?: boolean } = {},
): Started {
  let out = "";
  let err = "";
  let stop: () => void = () => undefined;
  const opened: string[] = [];
  const shutdown = new Promise<void>((r) => (stop = r));
  if (opts.fetch) vi.stubGlobal("fetch", opts.fetch);
  const code = run(
    argv,
    { out: (s) => (out += s), err: (s) => (err += s) },
    {
      cwd,
      env: { MIRAVIZ_PROM_TOKEN: SECRET },
      runtime: {
        connectors: { prometheus: promConnector } as Partial<Record<ConnectorType, Connector>>,
      },
      clock: { nowMs: () => Date.parse("2026-12-06T12:00:00.000Z") },
      openUrl: (u) => opened.push(u),
      untilShutdown: () => shutdown,
      ...(opts.realStages === true ? {} : { stages: fakeStages }),
    },
  );
  return { code, out: () => out, err: () => err, stop: () => stop(), opened };
}

async function firstLine(s: Started): Promise<string> {
  for (let i = 0; i < 500; i++) {
    const o = s.out();
    if (o.includes("\n")) return o.slice(0, o.indexOf("\n"));
    const done = await Promise.race([
      s.code.then(() => true),
      new Promise((r) => setTimeout(() => r(false), 10)),
    ]);
    if (done) throw new Error(`exited early: ${s.out()} ${s.err()}`);
  }
  throw new Error("no output");
}

function http(
  url: string,
  opts: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const r = httpRequest(url, { method: opts.method ?? "GET", headers: opts.headers }, (res) => {
      let text = "";
      res.on("data", (c: Buffer) => (text += c.toString("utf8")));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, text }));
    });
    r.on("error", reject);
    if (opts.body !== undefined) r.write(opts.body);
    r.end();
  });
}

describe("serve --live --json", () => {
  it("prints exactly one line { ok, url, port }, serves the real live page, and exits 0 on shutdown", async () => {
    put("s.miraviz.json", SPEC);
    put("miraviz.sources.json", SOURCES);
    const s = start(["serve", "--live", "s.miraviz.json", "--no-open", "--json"]);
    const line = await firstLine(s);
    const j = JSON.parse(line);
    expect(Object.keys(j).sort()).toEqual(["ok", "port", "url"]);
    expect(j.ok).toBe(true);
    expect(j.url).toBe(
      `http://127.0.0.1:${j.port}/?token=${new URL(j.url).searchParams.get("token")}`,
    );
    expect(new URL(j.url).searchParams.get("token")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(s.opened).toEqual([]);

    const page = await http(j.url);
    expect(page.status).toBe(200);
    expect(page.text).toContain(
      `<meta http-equiv="Content-Security-Policy" content="${CSP_LIVE}">`,
    );
    expect(page.text).toContain('"apiBase":"/api"');
    expect(page.text).not.toContain(SECRET);
    expect(page.text).not.toContain("prom.test");
    expect(page.text).not.toContain("tenant-a");
    expect(page.text).not.toContain("MIRAVIZ_PROM_TOKEN");

    s.stop();
    expect(await s.code).toBe(0);
    expect(s.out()).toBe(`${line}\n`);
    expect(s.err()).toBe(""); // the request log is silent under --json
    const refused = await new Promise<string>((resolve) => {
      const c = connect(j.port, "127.0.0.1");
      c.on("connect", () => resolve("connected"));
      c.on("error", (e: NodeJS.ErrnoException) => resolve(e.code ?? "error"));
    });
    expect(refused).toBe("ECONNREFUSED");
  });

  it("opens the browser unless --no-open; human mode logs requests to stderr without the token", async () => {
    put("s.miraviz.json", SPEC);
    put("miraviz.sources.json", SOURCES);
    const s = start(["serve", "--live", "s.miraviz.json"]);
    const line = await firstLine(s);
    const url = line.replace(/^miraviz live: /, "");
    expect(s.opened).toEqual([url]);
    await http(url);
    s.stop();
    expect(await s.code).toBe(0);
    expect(s.err()).toMatch(/^GET \/ 200 \d+ms\n$/);
    expect(s.err()).not.toContain(new URL(url).searchParams.get("token") as string);
  });

  it("--port binds the given port", async () => {
    put("s.miraviz.json", SPEC);
    put("miraviz.sources.json", SOURCES);
    const free = await new Promise<number>((resolve) => {
      const srv = createServer();
      srv.listen(0, "127.0.0.1", () => {
        const p = (srv.address() as { port: number }).port;
        srv.close(() => resolve(p));
      });
    });
    const s = start([
      "serve",
      "--live",
      "s.miraviz.json",
      "--port",
      String(free),
      "--no-open",
      "--json",
    ]);
    expect(JSON.parse(await firstLine(s)).port).toBe(free);
    s.stop();
    expect(await s.code).toBe(0);
  });
});

describe("serve --live: real pipeline stages", () => {
  it("POST /api/panels/<id>/data returns a real PanelPayload (no E_INTERNAL)", async () => {
    put("s.miraviz.json", SPEC);
    put("miraviz.sources.json", SOURCES);
    const okFetch = (async () =>
      new Response('{"status":"success","data":{"resultType":"matrix","result":[]}}', {
        status: 200,
      })) as unknown as typeof globalThis.fetch;
    const s = start(["serve", "--live", "s.miraviz.json", "--no-open", "--json"], {
      realStages: true,
      fetch: okFetch,
    });
    const j = JSON.parse(await firstLine(s));
    const token = new URL(j.url).searchParams.get("token") as string;
    const r = await http(`http://127.0.0.1:${j.port}/api/panels/p1/data`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-miraviz-token": token },
      body: "{}",
    });
    expect(r.status).toBe(200);
    const p = JSON.parse(r.text);
    expect(p.config).toMatchObject({ id: "p1", widget: "echarts", chart: "line", timeAxis: true });
    expect(p.config.option).toBeTruthy();
    expect(Array.isArray(p.data.seriesData)).toBe(true);
    expect(r.text).not.toContain("E_INTERNAL");
    expect(r.text).not.toContain(SECRET);
    s.stop();
    expect(await s.code).toBe(0);
  });
});

describe("serve --live: secrets never reach responses or logs", () => {
  it("a backend error echoing the Authorization header is scrubbed; the success payload has no secret", async () => {
    put("s.miraviz.json", SPEC);
    put("miraviz.sources.json", SOURCES);
    let fail = true;
    const seen: string[] = [];
    const fakeFetch = (async (_url: string, init: RequestInit) => {
      const auth = new Headers(init.headers).get("authorization") ?? "";
      seen.push(auth);
      if (fail) return new Response(`denied for ${auth} (${SECRET})`, { status: 400 });
      return new Response('{"status":"success","data":{"resultType":"matrix","result":[]}}', {
        status: 200,
      });
    }) as typeof globalThis.fetch;
    const s = start(["serve", "--live", "s.miraviz.json", "--no-open"], { fetch: fakeFetch });
    const url = (await firstLine(s)).replace(/^miraviz live: /, "");
    const token = new URL(url).searchParams.get("token") as string;
    const post = (body: unknown) =>
      http(new URL("/api/panels/p1/data", url).href, {
        method: "POST",
        headers: { "content-type": "application/json", "x-miraviz-token": token },
        body: JSON.stringify(body),
      });
    const bad = await post({});
    expect(seen[0]).toBe(`Bearer ${SECRET}`); // the connector really used the secret
    expect(bad.status).toBe(502);
    expect(JSON.parse(bad.text).error.code).toBe("F_QUERY");
    expect(bad.text).not.toContain(SECRET);
    fail = false;
    const good = await post({ from: "now-5m", to: "now" });
    expect(good.status).toBe(200);
    expect(good.text).not.toContain(SECRET);
    s.stop();
    expect(await s.code).toBe(0);
    expect(s.err()).not.toContain(SECRET);
    expect(s.out()).not.toContain(SECRET);
  });
});

describe("serve: argument and startup errors", () => {
  const once = async (argv: string[]) => {
    let out = "";
    let err = "";
    const code = await run(
      argv,
      { out: (x) => (out += x), err: (x) => (err += x) },
      {
        cwd,
        env: {},
        openUrl: () => undefined,
        untilShutdown: () => Promise.resolve(),
      },
    );
    return { code, out, err, json: out.startsWith("{") ? JSON.parse(out) : undefined };
  };

  it.each([
    [["serve", "--live", "s.miraviz.json", "--port", "80", "--json"]],
    [["serve", "--live", "s.miraviz.json", "--port", "65536", "--json"]],
    [["serve", "--live", "s.miraviz.json", "--port", "abc", "--json"]],
    [["serve", "--live", "s.miraviz.json", "--port", "--json"]],
    [["serve", "--live", "s.miraviz.json", "--host", "0.0.0.0", "--json"]],
    [["serve", "--live", "--json"]],
    [["serve", "--live", "a.json", "b.json", "--json"]],
  ])("%j → E_USAGE (exit 2)", async (argv) => {
    put("s.miraviz.json", SPEC);
    put("miraviz.sources.json", SOURCES);
    const r = await once(argv);
    expect(r.code).toBe(2);
    expect(r.json.diagnostics[0].code).toBe("E_USAGE");
  });

  it("a port in use → E_USAGE (exit 2)", async () => {
    put("s.miraviz.json", SPEC);
    put("miraviz.sources.json", SOURCES);
    const busy = createServer();
    await new Promise<void>((r) => busy.listen(0, "127.0.0.1", () => r()));
    const port = (busy.address() as { port: number }).port;
    try {
      if (port < 1024) return;
      const r = await once([
        "serve",
        "--live",
        "s.miraviz.json",
        "--port",
        String(port),
        "--no-open",
        "--json",
      ]);
      expect(r.code).toBe(2);
      expect(r.json.diagnostics[0]).toMatchObject({ code: "E_USAGE" });
      expect(r.json.diagnostics[0].message).toContain("in use");
    } finally {
      busy.close();
    }
  });

  it("spec errors → exit 1 with the failure envelope", async () => {
    put("s.miraviz.json", { ...SPEC, panels: [{ ...SPEC.panels[0], data: "nope" }] });
    put("miraviz.sources.json", SOURCES);
    const r = await once(["serve", "--live", "s.miraviz.json", "--no-open", "--json"]);
    expect(r.code).toBe(1);
    expect(r.json).toMatchObject({ ok: false, diagnostics: [{ code: "E_UNKNOWN_DATA_REF" }] });
  });

  it("a missing sources config → exit 2 (E_SOURCES_CONFIG); a missing spec → exit 2", async () => {
    put("s.miraviz.json", SPEC);
    expect((await once(["serve", "--live", "s.miraviz.json", "--no-open", "--json"])).code).toBe(2);
    expect(
      (await once(["serve", "--live", "nope.json", "--no-open", "--json"])).json.diagnostics[0]
        .code,
    ).toBe("E_FILE_NOT_FOUND");
  });

  it("serve <file.html> of a missing file is E_FILE_NOT_FOUND (X1; see serve-file.test.ts)", async () => {
    const r = await once(["serve", "page.html", "--json"]);
    expect(r.code).toBe(2);
  });

  it("--help prints usage", async () => {
    const r = await once(["serve", "--help"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("serve --live <spec>");
  });
});

describe("waitForSignal", () => {
  it.each(["SIGINT", "SIGTERM"])("resolves on %s and removes both listeners", async (sig) => {
    const proc = new EventEmitter();
    const p = waitForSignal(proc);
    expect(proc.listenerCount("SIGINT")).toBe(1);
    proc.emit(sig);
    await p;
    expect(proc.listenerCount("SIGINT")).toBe(0);
    expect(proc.listenerCount("SIGTERM")).toBe(0);
  });
});

// P9: live server security and API tests (contracts §5.11, §10). Real HTTP on 127.0.0.1, port 0; fake stages only.
import {
  createServer as createHttpServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type OutgoingHttpHeaders,
} from "node:http";
import { connect } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CSP_LIVE,
  FetchError,
  createPipeline,
  type LiveSession,
  type PipelineDeps,
} from "@miraviz/core";
import { startLiveServer, type LiveServer } from "../src/index.js";
import { readBody } from "../src/server.js";
import {
  logs as logData,
  makeDeps,
  metric,
  spec,
  writeSpec,
  type FetchHandler,
  type Recorder,
} from "./fakes.js";

let cwd: string;
let server: LiveServer | undefined;
let logs: string[];
let rec: Recorder;
let token: string;
let session: LiveSession;

async function start(
  opts: { handler?: FetchHandler; maxResponseBytes?: number; over?: Partial<PipelineDeps> } = {},
): Promise<LiveServer> {
  writeSpec(cwd, spec());
  const made = makeDeps(cwd, { handler: opts.handler, over: opts.over });
  rec = made.rec;
  session = await createPipeline(made.deps).live("s.miraviz.json");
  logs = [];
  server = await startLiveServer({
    session,
    log: (l) => logs.push(l),
    ...(opts.maxResponseBytes !== undefined ? { maxResponseBytes: opts.maxResponseBytes } : {}),
  });
  token = new URL(server.url).searchParams.get("token") ?? "";
  return server;
}

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "miraviz-p9-server-"));
});
afterEach(async () => {
  await server?.close();
  server = undefined;
  rmSync(cwd, { recursive: true, force: true });
});

interface Res {
  status: number;
  headers: IncomingHttpHeaders;
  text: string;
  json?: { error?: { code: string; message: string } } & Record<string, unknown>;
}

function send(
  opts: {
    method?: string;
    path?: string;
    headers?: OutgoingHttpHeaders;
    body?: string | Buffer;
    host?: string | null;
    chunked?: boolean;
  } = {},
): Promise<Res> {
  const port = (server as LiveServer).port;
  const headers: OutgoingHttpHeaders = { ...opts.headers };
  if (opts.host !== null) headers.host = opts.host ?? `127.0.0.1:${port}`;
  if (opts.body !== undefined && !opts.chunked)
    headers["content-length"] = Buffer.byteLength(opts.body);
  return new Promise((resolve, reject) => {
    const r = httpRequest(
      {
        host: "127.0.0.1",
        port,
        method: opts.method ?? "GET",
        path: opts.path ?? "/",
        headers,
        setHost: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json: Res["json"];
          try {
            json = JSON.parse(text);
          } catch {
            json = undefined;
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json });
        });
      },
    );
    r.on("error", reject);
    if (opts.body !== undefined) r.write(opts.body);
    r.end();
  });
}

const api = (
  path: string,
  body: unknown = {},
  extra: { headers?: OutgoingHttpHeaders; method?: string; raw?: string; host?: string } = {},
): Promise<Res> =>
  send({
    method: extra.method ?? "POST",
    path,
    body: extra.raw ?? JSON.stringify(body),
    ...(extra.host !== undefined ? { host: extra.host } : {}),
    headers: { "content-type": "application/json", "x-miraviz-token": token, ...extra.headers },
  });

function raw(text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const s = connect((server as LiveServer).port, "127.0.0.1", () => s.write(text));
    let out = "";
    s.on("data", (d) => (out += d.toString("utf8")));
    s.on("end", () => resolve(out));
    s.on("error", reject);
  });
}

const errCode = (r: Res): string | undefined => r.json?.error?.code;

describe("startup", () => {
  it("binds 127.0.0.1 on a random port; url carries a 43-char base64url token", async () => {
    const s = await start();
    expect(s.port).toBeGreaterThan(0);
    expect(s.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]{43}$/);
    expect(new URL(s.url).port).toBe(String(s.port));
  });

  it("is not reachable on non-loopback interfaces", async () => {
    const s = await start();
    const ips = Object.values(networkInterfaces())
      .flat()
      .filter((i) => i !== undefined && i.family === "IPv4" && !i.internal)
      .map((i) => i!.address);
    for (const ip of ips) {
      const err = await new Promise<string>((resolve) => {
        const c = connect(s.port, ip);
        c.on("connect", () => {
          c.destroy();
          resolve("connected");
        });
        c.on("error", (e: NodeJS.ErrnoException) => resolve(e.code ?? "error"));
      });
      expect(err).not.toBe("connected");
    }
  });

  it("a second server gets a different token", async () => {
    const a = await start();
    const b = await startLiveServer({ session, log: () => undefined });
    try {
      expect(new URL(a.url).searchParams.get("token")).not.toBe(
        new URL(b.url).searchParams.get("token"),
      );
    } finally {
      await b.close();
    }
  });

  it("a port in use → E_USAGE", async () => {
    const a = await start();
    await expect(
      startLiveServer({ session, port: a.port, log: () => undefined }),
    ).rejects.toMatchObject({
      diagnostics: [{ code: "E_USAGE" }],
    });
  });

  it("close() stops the server", async () => {
    const s = await start();
    await s.close();
    server = undefined;
    const code = await new Promise<string>((resolve) => {
      const c = connect(s.port, "127.0.0.1");
      c.on("connect", () => resolve("connected"));
      c.on("error", (e: NodeJS.ErrnoException) => resolve(e.code ?? "error"));
    });
    expect(code).toBe("ECONNREFUSED");
  });
});

describe("GET /", () => {
  it("serves the live page with the security headers and CSP_LIVE", async () => {
    await start();
    const r = await send({ path: `/?token=${token}` });
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(r.headers["content-security-policy"]).toBe(CSP_LIVE);
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(r.headers["referrer-policy"]).toBe("no-referrer");
    expect(r.text).toBe(session.liveHtml());
  });

  it("localhost and 127.0.0.1 Host headers are both accepted (case-insensitive)", async () => {
    const s = await start();
    for (const host of [`localhost:${s.port}`, `LOCALHOST:${s.port}`, `127.0.0.1:${s.port}`]) {
      expect((await send({ path: `/?token=${token}`, host })).status).toBe(200);
    }
  });
});

describe("request checks (contracts §10.2), each failing on its own and in order", () => {
  // 1
  it("1: a foreign Host → 403 E_HOST (even with a valid token)", async () => {
    const s = await start();
    for (const host of [
      "evil.test",
      `evil.test:${s.port}`,
      `127.0.0.1:${s.port + 1}`,
      "127.0.0.1",
      `0.0.0.0:${s.port}`,
    ]) {
      const r = await send({ path: `/?token=${token}`, host });
      expect([host, r.status, errCode(r)]).toEqual([host, 403, "E_HOST"]);
    }
    const a = await api("/api/panels/p-lat/data", {}, { host: `rebind.attacker.test:${s.port}` });
    expect(a.status).toBe(403);
    expect(rec.fetches).toEqual([]);
  });
  it("1: a missing Host → 403", async () => {
    await start();
    const r = await send({ path: `/?token=${token}`, host: null });
    expect(r.status).toBe(403);
  });
  it("1: duplicate Host headers → 403", async () => {
    const s = await start();
    const out = await raw(
      `GET /?token=${token} HTTP/1.1\r\nHost: 127.0.0.1:${s.port}\r\nHost: evil.test\r\nConnection: close\r\n\r\n`,
    );
    expect(out).toMatch(/^HTTP\/1\.1 (403|400)/);
    expect(out).not.toContain("<!DOCTYPE");
  });
  it("1 before 2 and 3: foreign Host, foreign Origin, no token → 403 E_HOST", async () => {
    await start();
    const r = await send({ path: "/", host: "evil.test", headers: { origin: "http://evil.test" } });
    expect([r.status, errCode(r)]).toEqual([403, "E_HOST"]);
  });

  // 2
  it("2: a foreign Origin → 403 E_HOST (even with a valid token)", async () => {
    const s = await start();
    for (const origin of [
      "http://evil.test",
      "null",
      `https://127.0.0.1:${s.port}`,
      `http://127.0.0.1:${s.port + 1}`,
      `http://127.0.0.1:${s.port}/x`,
    ]) {
      const r = await api("/api/panels/p-lat/data", {}, { headers: { origin } });
      expect([origin, r.status, errCode(r)]).toEqual([origin, 403, "E_HOST"]);
    }
    expect(rec.fetches).toEqual([]);
  });
  it("2: same-origin Origin headers are accepted", async () => {
    const s = await start();
    for (const origin of [`http://127.0.0.1:${s.port}`, `http://localhost:${s.port}`]) {
      const r = await api("/api/panels/p-lat/data", {}, { headers: { origin } });
      expect(r.status).toBe(200);
    }
  });
  it("2 before 3: foreign Origin and no token → 403", async () => {
    await start();
    const r = await send({
      method: "POST",
      path: "/api/snapshot",
      headers: { origin: "http://evil.test" },
    });
    expect([r.status, errCode(r)]).toEqual([403, "E_HOST"]);
  });

  // 3
  it("3: no token / wrong token → 401 E_TOKEN", async () => {
    await start();
    expect(errCode(await send({ path: "/" }))).toBe("E_TOKEN");
    expect((await send({ path: "/?token=" })).status).toBe(401);
    expect((await send({ path: `/?token=${token}x` })).status).toBe(401);
    expect(
      (await send({ path: `/?token=${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}` }))
        .status,
    ).toBe(401);
    expect((await send({ path: `/?token=${token}&token=${token}` })).status).toBe(401);
    expect(
      (await api("/api/panels/p-lat/data", {}, { headers: { "x-miraviz-token": "nope" } })).status,
    ).toBe(401);
    expect(
      (await api("/api/panels/p-lat/data", {}, { headers: { "x-miraviz-token": "" } })).status,
    ).toBe(401);
    expect(rec.fetches).toEqual([]);
  });
  it("3: a token in an API query string is ignored", async () => {
    await start();
    const r = await send({
      method: "POST",
      path: `/api/panels/p-lat/data?token=${token}`,
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect([r.status, errCode(r)]).toEqual([401, "E_TOKEN"]);
  });
  it("3: the page route does not take the header token", async () => {
    await start();
    const r = await send({ path: "/", headers: { "x-miraviz-token": token } });
    expect(r.status).toBe(401);
  });
  it("3 before 4: an unknown route without a token → 401, with a token → 404", async () => {
    await start();
    expect((await send({ path: "/favicon.ico" })).status).toBe(401);
    expect((await send({ path: "/api/nope", headers: { "x-miraviz-token": token } })).status).toBe(
      404,
    );
  });

  // 4
  it("4: unknown routes and panels → 404 E_NOT_FOUND; wrong methods → 405 E_REQUEST", async () => {
    await start();
    expect(errCode(await send({ path: `/nope?token=${token}` }))).toBe("E_NOT_FOUND");
    expect((await api("/api/panels/nope/data")).status).toBe(404);
    expect((await api("/api/panels/__proto__/data")).status).toBe(404);
    expect((await api("/api/panels/p-lat/data/")).status).toBe(404);
    expect((await api("/api/panels/p-lat")).status).toBe(404);
    expect((await api("/api/panels/%E0%A4%A/data")).status).toBe(404);
    const get = await send({
      path: "/api/panels/p-lat/data",
      headers: { "x-miraviz-token": token },
    });
    expect([get.status, errCode(get), get.headers.allow]).toEqual([405, "E_REQUEST", "POST"]);
    const post = await send({ method: "POST", path: `/?token=${token}` });
    expect([post.status, post.headers.allow]).toEqual([405, "GET"]);
    expect((await api("/api/snapshot", {}, { method: "PUT" })).status).toBe(405);
  });
  it("4 before 5: an unknown panel with a wrong content type → 404", async () => {
    await start();
    const r = await api("/api/panels/nope/data", {}, { headers: { "content-type": "text/plain" } });
    expect(r.status).toBe(404);
  });

  // 5
  it("5: a content type other than application/json → 415 E_REQUEST", async () => {
    await start();
    for (const ct of [
      "text/plain",
      "application/x-www-form-urlencoded",
      "multipart/form-data",
      "application/jsonx",
    ]) {
      const r = await api("/api/panels/p-lat/data", {}, { headers: { "content-type": ct } });
      expect([ct, r.status, errCode(r)]).toEqual([ct, 415, "E_REQUEST"]);
    }
    const none = await send({
      method: "POST",
      path: "/api/panels/p-lat/data",
      headers: { "x-miraviz-token": token },
      body: "{}",
    });
    expect(none.status).toBe(415);
    const ok = await api(
      "/api/panels/p-lat/data",
      {},
      { headers: { "content-type": "application/json; charset=utf-8" } },
    );
    expect(ok.status).toBe(200);
  });
  it("5 before 6: oversize body with a wrong content type → 415", async () => {
    await start();
    const r = await api(
      "/api/panels/p-lat/data",
      {},
      { raw: "x".repeat(5000), headers: { "content-type": "text/plain" } },
    );
    expect(r.status).toBe(415);
  });

  // 6
  it("6: a body over 4096 bytes → 413 (content-length and chunked)", async () => {
    await start();
    const big = JSON.stringify({ from: "now-1h", to: "now", pad: "x".repeat(5000) });
    const a = await api("/api/panels/p-lat/data", {}, { raw: big });
    expect([a.status, errCode(a)]).toEqual([413, "E_REQUEST"]);
    const b = await send({
      method: "POST",
      path: "/api/panels/p-lat/data",
      headers: {
        "content-type": "application/json",
        "x-miraviz-token": token,
        "transfer-encoding": "chunked",
      },
      body: big,
      chunked: true,
    });
    expect(b.status).toBe(413);
    const exact = await api("/api/panels/p-lat/data", {}, { raw: `{}${" ".repeat(4094)}` });
    expect(exact.status).toBe(200);
  });
  it("6 before 7: 5000 bytes of invalid JSON → 413", async () => {
    await start();
    expect((await api("/api/panels/p-lat/data", {}, { raw: "{".repeat(5000) })).status).toBe(413);
  });

  // 7
  it("7: the body must be a JSON object without duplicate keys and only from/to/source", async () => {
    await start();
    const bad = [
      "",
      "not json",
      "[]",
      "null",
      '"x"',
      '{"from":"now-1h","from":"now-2h","to":"now"}',
      '{"query":"up"}',
      '{"expr":"sum(rate(x[5m]))"}',
      '{"url":"http://169.254.169.254/"}',
      '{"headers":{"Authorization":"Bearer x"}}',
      '{"from":"now-1h","to":"now","source":{},"extra":1}',
      "\xff\xfe",
    ];
    for (const b of bad) {
      const r = await api("/api/panels/p-lat/data", {}, { raw: b });
      expect([b, r.status, errCode(r)]).toEqual([b, 400, "E_REQUEST"]);
      expect(r.text).not.toContain("169.254");
      expect(r.text).not.toContain("sum(rate");
    }
    expect(rec.fetches).toEqual([]); // never an open proxy
  });
  it("7 before 8: an unknown key with a bad time → the unknown-key error", async () => {
    await start();
    const r = await api("/api/panels/p-lat/data", { query: "x", from: "bad" });
    expect(r.json?.error?.message).toMatch(/may only contain/);
  });

  // 8
  it("8: from/to both or neither, valid TimeExprs, from < to → else 400 E_REQUEST", async () => {
    await start();
    for (const body of [
      { from: "now-1h" },
      { to: "now" },
      { from: "yesterday", to: "now" },
      { from: 1, to: 2 },
      { from: "now", to: "now-1h" },
      { from: "2101-01-01T00:00:00Z", to: "2102-01-01T00:00:00Z" },
    ]) {
      const r = await api("/api/panels/p-lat/data", body);
      expect([body, r.status, errCode(r)]).toEqual([body, 400, "E_REQUEST"]);
    }
    expect(rec.fetches).toEqual([]);
  });
  it("8 before 9: a bad time with a bad source → the time error", async () => {
    await start();
    const r = await api("/api/panels/p-lat/data", { from: "x", to: "now", source: 1 });
    expect(r.json?.error?.message).toMatch(/^from /);
  });

  // 9
  it("9: source keys must be source-backed data ids of the panel and values SourceNames", async () => {
    await start();
    for (const source of [
      "prom",
      ["prom"],
      { errors: "prom-two" },
      { archive: "prom-two" },
      { latency: "Prom" },
      { latency: 1 },
    ]) {
      const r = await api("/api/panels/p-lat/data", { source });
      expect([source, r.status, errCode(r)]).toEqual([source, 400, "E_REQUEST"]);
    }
  });
  it("9 before 10: a non-panel key with an unknown source → E_REQUEST", async () => {
    await start();
    const r = await api("/api/panels/p-lat/data", { source: { errors: "nope" } });
    expect(errCode(r)).toBe("E_REQUEST");
  });

  // 10
  it("10: an unknown source → 400 E_SOURCE_UNKNOWN", async () => {
    await start();
    const r = await api("/api/panels/p-lat/data", { source: { latency: "nope" } });
    expect([r.status, errCode(r)]).toEqual([400, "E_SOURCE_UNKNOWN"]);
  });

  // 11
  it("11: a source of another connector type → 400 E_SOURCE_TYPE", async () => {
    await start();
    const r = await api("/api/panels/p-lat/data", { source: { latency: "logs" } });
    expect([r.status, errCode(r)]).toEqual([400, "E_SOURCE_TYPE"]);
    expect(rec.fetches).toEqual([]);
  });
});

describe("POST /api/panels/:id/data", () => {
  it("returns the PanelPayload as JSON with the API headers, running only the spec's query", async () => {
    await start();
    const r = await api("/api/panels/p-cmp/data", {
      from: "now-6h",
      to: "now",
      source: { errors: "prom-two" },
    });
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toBe("application/json; charset=utf-8");
    expect(r.headers["content-security-policy"]).toBe("default-src 'none'");
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(r.headers["referrer-policy"]).toBe("no-referrer");
    expect(r.json).toMatchObject({
      config: { id: "p-cmp", widget: "echarts" },
      data: { notices: [] },
    });
    expect(rec.fetches.map((f) => [f.source, f.query])).toEqual([
      ["prom", { expr: "up" }],
      ["prom-two", { expr: "errors" }],
    ]);
  });

  it("backend errors map to 502 / 504 with sanitized messages", async () => {
    let code: "F_QUERY" | "F_TIMEOUT" = "F_QUERY";
    await start({
      handler: () => {
        throw new FetchError(code, "prom: query failed: \u001b[31mbad‮ <b>");
      },
    });
    const a = await api("/api/panels/p-lat/data");
    expect([a.status, errCode(a)]).toEqual([502, "F_QUERY"]);
    expect(a.json?.error?.message).toBe("prom: query failed: bad <b>");
    code = "F_TIMEOUT";
    expect((await api("/api/panels/p-lat/data")).status).toBe(504);
  });

  it("an unexpected stage error → 500 E_INTERNAL with no details", async () => {
    await start({
      handler: () => {
        throw new Error("ECONNRESET at /home/user/secret/path token=abc");
      },
    });
    const r = await api("/api/panels/p-lat/data");
    expect([r.status, errCode(r)]).toEqual([500, "E_INTERNAL"]);
    expect(r.text).not.toContain("secret");
  });

  it("a payload over maxResponseBytes → 502 F_LIMIT", async () => {
    await start({ maxResponseBytes: 64 });
    const r = await api("/api/panels/p-lat/data");
    expect([r.status, errCode(r)]).toEqual([502, "F_LIMIT"]);
  });

  it("other E_* without their own status → 422", async () => {
    await start({
      over: {
        transform: {
          apply: () => ({
            ok: false,
            error: {
              code: "E_TRANSFORM_KIND",
              severity: "error",
              pointer: "",
              message: "rate does not apply to log data",
            },
            steps: [],
          }),
          shapeOf: () => {
            throw new Error("unused");
          },
          downsample: (d: never) => d,
        },
      } as unknown as Partial<PipelineDeps>,
    });
    const r = await api("/api/panels/p-lat/data");
    expect([r.status, errCode(r)]).toEqual([422, "E_TRANSFORM_KIND"]);
  });

  it("panels run concurrently and a slow one does not block another", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    await start({
      handler: async (c) => {
        if ((c.query as { expr?: string }).expr === "up") await gate;
        const d = c.source === "logs" ? logData() : metric();
        return { dataset: d, format: "prometheus-matrix", truncation: d.truncation };
      },
    });
    const slow = api("/api/panels/p-lat/data");
    const fast = await api("/api/panels/p-logs/data");
    expect(fast.status).toBe(200);
    release();
    expect((await slow).status).toBe(200);
  });
});

describe("POST /api/snapshot", () => {
  it("saves and answers { ok, files }", async () => {
    await start();
    const r = await api("/api/snapshot", { source: { errors: "prom-two" } });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({
      ok: true,
      files: [
        ".miraviz/snapshots/s/latency.json",
        ".miraviz/snapshots/s/errors.json",
        ".miraviz/snapshots/s/lines.json",
        ".miraviz/snapshots/s/cpu.json",
        "s.html",
      ],
    });
  });
  it("source keys are checked against the whole spec", async () => {
    await start();
    expect(errCode(await api("/api/snapshot", { source: { archive: "prom" } }))).toBe("E_REQUEST");
    expect(errCode(await api("/api/snapshot", { source: { lines: "prom" } }))).toBe(
      "E_SOURCE_TYPE",
    );
  });
});

describe("logs", () => {
  it("one line per request: method, path without query string, status, duration; never the token or bodies", async () => {
    await start();
    await send({ path: `/?token=${token}` });
    await api("/api/panels/p-lat/data", { from: "now-1h", to: "now" });
    await api("/api/panels/p-lat/data", { query: "secret-query" });
    await send({ path: `/nope?token=${token}&x=%1b%5b2J` });
    expect(logs).toHaveLength(4);
    expect(logs[0]).toMatch(/^GET \/ 200 \d+ms$/);
    expect(logs[1]).toMatch(/^POST \/api\/panels\/p-lat\/data 200 \d+ms$/);
    expect(logs[2]).toMatch(/^POST \/api\/panels\/p-lat\/data 400 \d+ms$/);
    expect(logs[3]).toMatch(/^GET \/nope 404 \d+ms$/);
    const all = logs.join("\n");
    expect(all).not.toContain(token);
    expect(all).not.toContain("secret-query");
    expect(all).not.toContain("now-1h");
  });
});

describe("PR #22 review fixes", () => {
  it("Q02: E_SOURCE_UNKNOWN / E_SOURCE_TYPE never echo the client-sent source name", async () => {
    await start();
    const u = await api("/api/panels/p-lat/data", { source: { latency: "zz-secret-name" } });
    expect([u.status, errCode(u)]).toEqual([400, "E_SOURCE_UNKNOWN"]);
    expect(u.text).not.toContain("zz-secret-name");
    expect(u.json?.error?.message).toBe("source is not in miraviz.sources.json");
    const t = await api("/api/panels/p-lat/data", { source: { latency: "logs" } });
    expect([t.status, errCode(t)]).toEqual([400, "E_SOURCE_TYPE"]);
    expect(t.json?.error?.message).toBe("source has a different connector type");
  });

  it("Q03: readBody rejects when the client disconnects mid-body (no pending promise)", async () => {
    let srv: ReturnType<typeof createHttpServer> | undefined;
    const settled = new Promise<string>((resolve) => {
      srv = createHttpServer((req) => {
        readBody(req, 4096).then(
          () => resolve("resolved"),
          () => resolve("rejected"),
        );
      });
      (srv as NonNullable<typeof srv>).listen(0, "127.0.0.1", () => {
        const { port } = (srv as NonNullable<typeof srv>).address() as { port: number };
        const c = connect(port, "127.0.0.1", () => {
          c.write("POST / HTTP/1.1\r\nHost: x\r\nContent-Length: 100\r\n\r\n0123456789");
          setTimeout(() => c.destroy(), 30);
        });
        c.on("error", () => undefined);
      });
    });
    const result = await Promise.race([
      settled,
      new Promise((r) => setTimeout(() => r("pending"), 3000)),
    ]);
    srv?.close();
    expect(result).toBe("rejected");
  });

  it("Q04: failures answered before the body is read close the connection", async () => {
    await start();
    const good = { "content-type": "application/json", "x-miraviz-token": token };
    const cases: Array<[number, Promise<Res>]> = [
      [403, api("/api/panels/p-lat/data", {}, { host: "evil.test" })],
      [401, api("/api/panels/p-lat/data", {}, { headers: { "x-miraviz-token": "wrong" } })],
      [404, api("/api/panels/nope/data", {})],
      [405, send({ method: "GET", path: "/api/snapshot", headers: good })],
      [415, api("/api/panels/p-lat/data", {}, { headers: { "content-type": "text/plain" } })],
      [413, api("/api/panels/p-lat/data", {}, { raw: "x".repeat(5000) })],
    ];
    for (const [status, p] of cases) {
      const r = await p;
      expect(r.status).toBe(status);
      expect(r.headers.connection).toBe("close");
    }
    // after the body was read, a failure may keep the connection alive
    const bad = await api("/api/panels/p-lat/data", {}, { raw: "not json" });
    expect(bad.status).toBe(400);
  });
});

describe("C3b A-Q01: a failed API call aborts its work", () => {
  it("the signal handed to the session is aborted once the call fails", async () => {
    await start();
    await server?.close();
    let seen: AbortSignal | undefined;
    const failing: LiveSession = {
      ...session,
      panel: async (_id, _body, sig) => {
        seen = sig;
        throw new FetchError("F_QUERY", "backend said no");
      },
    };
    server = await startLiveServer({ session: failing, log: () => undefined });
    token = new URL(server.url).searchParams.get("token") ?? "";
    const r = await api("/api/panels/p-lat/data", {});
    expect(r.json?.error?.code).toBe("F_QUERY");
    expect(seen?.aborted).toBe(true);
  });
});

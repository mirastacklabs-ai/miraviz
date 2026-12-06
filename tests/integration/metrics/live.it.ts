// MT7 / M3: `serve --live` against containerised Prometheus and VictoriaMetrics. The server API is driven from the
// test (the page in a browser is task C1): range changes re-query, and the server rejects bad requests.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  SECRET,
  anchorS,
  cleanup,
  endpoints,
  enabled,
  http,
  iso,
  metricSpec,
  put,
  seeded,
  seededAt,
  sourcesFile,
  startLive,
  tempDir,
  type Live,
  type Res,
} from "./support.js";

let cwd: string;
let live: Live;
const responses: string[] = [];
const seen = (r: Res): Res => {
  responses.push(r.text);
  return r;
};

interface Payload {
  config: { id: string; widget: string; timeAxis: boolean };
  data: {
    range: { fromMs: number; toMs: number } | null;
    seriesData?: Array<Array<[number, number | null]>>;
    truncation: { truncated: boolean };
  };
}

beforeAll(async () => {
  if (!enabled) return;
  cwd = tempDir("live");
  put(cwd, ".gitignore", ".miraviz/\n");
  put(cwd, "miraviz.sources.json", sourcesFile());
  put(cwd, "live.miraviz.json", metricSpec());
  live = await startLive(cwd, "live.miraviz.json");
});
afterAll(async () => {
  if (!enabled) return;
  await live?.stop();
  if (cwd) cleanup(cwd);
});

const d = describe.skipIf(!enabled);
const panel = (body?: unknown, o: { token?: string | null; host?: string } = {}) =>
  http(live.port, {
    path: "/api/panels/p1/data",
    token: o.token === undefined ? live.token : o.token,
    ...(o.host ? { host: o.host } : {}),
    ...(body !== undefined ? { body } : {}),
  }).then(seen);

function points(p: Payload): Array<[number, number | null]> {
  const s = p.data.seriesData ?? [];
  expect(s).toHaveLength(1);
  return s[0] ?? [];
}

d("serve --live: data and range changes (needs scripts/it.sh test metrics)", () => {
  it("serves the live page with the token and the live CSP, without credentials or backend URLs", async () => {
    const r = seen(await http(live.port, { method: "GET", path: `/?token=${live.token}` }));
    expect(r.status).toBe(200);
    expect(r.text).toContain("connect-src 'self'");
    const e = endpoints();
    for (const bad of [SECRET, e.prometheus, e.victoriametrics, "127.0.0.1:1"])
      expect(r.text).not.toContain(bad);
  });

  it("POST with no body uses spec.time and returns seeded values", async () => {
    const r = await panel({});
    expect(r.status, r.text).toBe(200);
    const p = r.json as unknown as Payload;
    expect(p.config.id).toBe("p1");
    expect(p.config.timeAxis).toBe(true);
    expect(p.data.range).toEqual({ fromMs: (anchorS - 3600) * 1000, toMs: anchorS * 1000 });
    const pts = points(p);
    expect(pts.length).toBeGreaterThan(20);
    const values = seeded("app_queue_depth", { service: "svc-07" });
    for (const [t, v] of pts) expect(v).toBe(seededAt(values, t));
  });

  it("a different range re-queries: another window, other points, still seeded values", async () => {
    const a = (await panel({ from: iso(anchorS - 3600), to: iso(anchorS) }))
      .json as unknown as Payload;
    const b = (await panel({ from: iso(anchorS - 7200), to: iso(anchorS - 3600) }))
      .json as unknown as Payload;
    expect(a.data.range).toEqual({ fromMs: (anchorS - 3600) * 1000, toMs: anchorS * 1000 });
    expect(b.data.range).toEqual({
      fromMs: (anchorS - 7200) * 1000,
      toMs: (anchorS - 3600) * 1000,
    });
    const pa = points(a);
    const pb = points(b);
    const values = seeded("app_queue_depth", { service: "svc-07" });
    for (const [t, v] of pb) {
      expect(t).toBeGreaterThanOrEqual((anchorS - 7200) * 1000);
      expect(t).toBeLessThanOrEqual((anchorS - 3600) * 1000);
      expect(v).toBe(seededAt(values, t));
    }
    // Disjoint windows (the boundary point may be shared): the result window moved with the request.
    const ta = new Set(pa.map(([t]) => t));
    expect(pb.filter(([t]) => ta.has(t)).length).toBeLessThanOrEqual(1);
    expect(Math.max(...pb.map(([t]) => t))).toBeLessThan(Math.max(...pa.map(([t]) => t)));
    // A narrower window returns fewer points than the hour.
    const c = (await panel({ from: iso(anchorS - 600), to: iso(anchorS) }))
      .json as unknown as Payload;
    expect(points(c).length).toBeLessThan(pa.length);
  });

  it("relative ranges (now-<d>) are resolved by the server", async () => {
    const r = await panel({ from: "now-30d", to: "now" });
    expect(r.status, r.text).toBe(200);
    const p = r.json as unknown as Payload;
    const { fromMs, toMs } = p.data.range as { fromMs: number; toMs: number };
    expect(toMs - fromMs).toBe(30 * 86_400_000);
    expect(Math.abs(toMs - Date.now())).toBeLessThan(10_000);
  });

  it("the source override re-queries through VictoriaMetrics with the same values", async () => {
    const base = (await panel({})).json as unknown as Payload;
    const r = await panel({ source: { depth: "vm" } });
    expect(r.status, r.text).toBe(200);
    const other = r.json as unknown as Payload;
    const mb = new Map(points(other));
    const shared = points(base).filter(([t]) => mb.has(t));
    expect(shared.length).toBeGreaterThan(20);
    for (const [t, v] of shared) expect(mb.get(t)).toBe(v);
  });

  it("an unreachable source fails with a sanitized 502/504: host only (contracts §8), no URL or secret", async () => {
    const r = await panel({ source: { depth: "dead" } });
    expect([502, 504]).toContain(r.status);
    expect((r.json?.["error"] as { code: string }).code).toBe("F_UNREACHABLE");
    expect(r.text).not.toContain("http://");
    expect(r.text).not.toContain(SECRET);
  });

  it("POST /api/snapshot saves the range as snapshots + HTML", async () => {
    const r = seen(
      await http(live.port, {
        path: "/api/snapshot",
        token: live.token,
        body: { from: iso(anchorS - 1800), to: iso(anchorS) },
      }),
    );
    expect(r.status, r.text).toBe(200);
    const files = (r.json as unknown as { files: string[] }).files;
    expect(files.length).toBeGreaterThanOrEqual(2);
    for (const f of files) expect(existsSync(join(cwd, f)), f).toBe(true);
    const snap = files.find((f) => f.endsWith("depth.json")) as string;
    const text = readFileSync(join(cwd, snap), "utf8");
    expect(text).not.toContain(SECRET);
    expect(JSON.parse(text).provenance.range.fromMs).toBe((anchorS - 1800) * 1000);
  });
});

d("serve --live: rejections and secrets (needs scripts/it.sh test metrics)", () => {
  it("no token -> 401 E_TOKEN; wrong token -> 401", async () => {
    for (const token of [null, "x".repeat(43)]) {
      const r = await panel({}, { token });
      expect(r.status).toBe(401);
      expect((r.json?.["error"] as { code: string }).code).toBe("E_TOKEN");
    }
    const page = seen(await http(live.port, { method: "GET", path: "/" }));
    expect(page.status).toBe(401);
    // A token in an API query string does not count.
    const q = seen(
      await http(live.port, { path: `/api/panels/p1/data?token=${live.token}`, body: {} }),
    );
    expect(q.status).toBe(401);
  });

  it("foreign Host header -> 403 E_HOST (with and without a token)", async () => {
    for (const host of [`attacker.example:${live.port}`, "127.0.0.1:1", "evil.test"]) {
      const r = await panel({}, { host });
      expect(r.status, host).toBe(403);
      expect((r.json?.["error"] as { code: string }).code).toBe("E_HOST");
      const g = seen(await http(live.port, { method: "GET", path: `/?token=${live.token}`, host }));
      expect(g.status).toBe(403);
    }
    // A foreign Origin is rejected too.
    const o = seen(
      await http(live.port, {
        path: "/api/panels/p1/data",
        token: live.token,
        body: {},
        headers: { origin: "http://attacker.example" },
      }),
    );
    expect(o.status).toBe(403);
    expect((o.json?.["error"] as { code: string }).code).toBe("E_HOST");
  });

  it("a body carrying query text, a URL, headers or credentials -> 400 E_REQUEST", async () => {
    const e = endpoints();
    const bodies: unknown[] = [
      { query: "up" },
      { expr: "up" },
      { url: e.prometheus },
      { headers: { authorization: "Bearer x" } },
      { auth: SECRET },
      { from: "now-1h", to: "now", expr: 'app_queue_depth{service="svc-01"}' },
      { source: { depth: e.prometheus } },
      { source: { depth: "vm", other: "vm" } },
      { from: "now-1h" },
      { from: "now", to: "now-1h" },
    ];
    for (const body of bodies) {
      const r = await panel(body);
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect((r.json?.["error"] as { code: string }).code).toBe("E_REQUEST");
    }
    // Duplicate keys are rejected, not last-wins; so is a wrong content type.
    const dup = seen(
      await http(live.port, {
        path: "/api/panels/p1/data",
        token: live.token,
        raw: '{"from":"now-1h","from":"now-2h","to":"now"}',
      }),
    );
    expect(dup.status).toBe(400);
    expect((dup.json?.["error"] as { code: string }).code).toBe("E_REQUEST");
    const ct = seen(
      await http(live.port, {
        path: "/api/panels/p1/data",
        token: live.token,
        raw: "{}",
        headers: { "content-type": "text/plain" },
      }),
    );
    expect(ct.status).toBe(415);
    expect((ct.json?.["error"] as { code: string }).code).toBe("E_REQUEST");
  });

  it("an unknown source -> 400 E_SOURCE_UNKNOWN; an unknown panel -> 404", async () => {
    const r = await panel({ source: { depth: "no-such-source" } });
    expect(r.status).toBe(400);
    expect((r.json?.["error"] as { code: string }).code).toBe("E_SOURCE_UNKNOWN");
    expect(r.text).not.toContain("no-such-source");
    const n = seen(
      await http(live.port, { path: "/api/panels/nope/data", token: live.token, body: {} }),
    );
    expect(n.status).toBe(404);
  });

  it("the dummy secret and backend URLs appear in no response and not in the server output", () => {
    const e = endpoints();
    expect(responses.length).toBeGreaterThan(20);
    for (const text of responses) {
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain(e.prometheus);
      expect(text).not.toContain(e.victoriametrics);
    }
    // The first stdout line is the { ok, url, port } line, which carries the token by design; nothing else may.
    const rest = live.output().slice(live.output().indexOf("\n") + 1);
    expect(rest).not.toContain(SECRET);
    expect(rest).not.toContain(live.token);
  });
});

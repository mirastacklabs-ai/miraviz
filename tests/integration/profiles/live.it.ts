// PR5 / M4: `serve --live` against Pyroscope and the Go pprof-app. The server API is driven from the test (the page in a
// browser is task C1): a Pyroscope range change re-queries and re-renders the flame graph; a pprof-http panel is timeless.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  FULL,
  LAST5,
  PROFILE_COUNT,
  SECRET,
  appSpec,
  cleanup,
  enabled,
  endpoints,
  http,
  iso,
  put,
  pyroSpec,
  settleGoHeap,
  seededStacks,
  seededTotal,
  sourcesFile,
  startLive,
  stacksOf,
  tempDir,
  type Flame,
  type Live,
  type Res,
} from "./support.js";

let cwd: string;
let pyro: Live;
let app: Live;
const responses: string[] = [];

beforeAll(async () => {
  if (!enabled) return;
  cwd = tempDir("profiles-live");
  put(cwd, ".gitignore", ".miraviz/\n");
  put(cwd, "miraviz.sources.json", sourcesFile());
  put(cwd, "pyro.miraviz.json", pyroSpec());
  put(cwd, "app.miraviz.json", appSpec());
  pyro = await startLive(cwd, "pyro.miraviz.json");
  app = await startLive(cwd, "app.miraviz.json");
}, 60_000);
afterAll(async () => {
  if (!enabled) return;
  await pyro?.stop();
  await app?.stop();
  if (cwd) cleanup(cwd);
});

const d = describe.skipIf(!enabled);

interface Payload {
  config: { id: string; widget: string };
  data: {
    widget: Flame;
    range: { fromMs: number; toMs: number } | null;
    truncation: { truncated: boolean };
  };
}
async function panel(live: Live, id: string, body: unknown = {}): Promise<Res> {
  const r = await http(live.port, { path: `/api/panels/${id}/data`, token: live.token, body });
  responses.push(r.text);
  return r;
}
/** Pyroscope ingests asynchronously (about a minute after the seed on a cold stack): ask until the full seeded total
 *  is there, for at most INGEST_WAIT_MS, which stays inside the INGEST_TEST_MS timeout of the tests that wait. */
const INGEST_WAIT_MS = 100_000;
const INGEST_TEST_MS = 120_000;
async function fullFlame(): Promise<Payload> {
  let last = "";
  const deadline = performance.now() + INGEST_WAIT_MS;
  while (performance.now() < deadline) {
    const r = await panel(pyro, "flame", {});
    last = r.text.slice(0, 300);
    if (r.status === 200) {
      const p = r.json as unknown as Payload;
      if (p.data.widget.totals.value === seededTotal(PROFILE_COUNT)) return p;
    }
    await new Promise((res) => setTimeout(res, 2000));
  }
  throw new Error(`Pyroscope never reached the seeded total: ${last}`);
}

d("serve --live on Pyroscope (needs scripts/it.sh test profiles)", () => {
  it(
    "spec.time returns the seeded stacks; the page is live-CSP and leaks nothing",
    async () => {
      const p = await fullFlame();
      expect(p.config.widget).toBe("flame");
      expect(p.data.range).toEqual({ fromMs: FULL.from * 1000, toMs: FULL.to * 1000 });
      expect(stacksOf(p.data.widget)).toEqual(seededStacks(PROFILE_COUNT));
      const page = await http(pyro.port, { method: "GET", path: `/?token=${pyro.token}` });
      expect(page.status).toBe(200);
      expect(page.text).toContain("connect-src 'self'");
      for (const bad of [SECRET, endpoints()["pyroscope"] as string])
        expect(page.text).not.toContain(bad);
    },
    INGEST_TEST_MS,
  );

  it(
    "a range change re-queries and the flame graph changes (M4)",
    async () => {
      const full = await fullFlame();
      const r = await panel(pyro, "flame", { from: iso(LAST5.from), to: iso(LAST5.to) });
      expect(r.status, r.text.slice(0, 300)).toBe(200);
      const p = r.json as unknown as Payload;
      expect(p.data.range).toEqual({ fromMs: LAST5.from * 1000, toMs: LAST5.to * 1000 });
      expect(p.data.widget.totals.value).toBe(seededTotal(5));
      expect(p.data.widget.totals.value).toBeLessThan(full.data.widget.totals.value);
      expect(stacksOf(p.data.widget)).toEqual(seededStacks(5));
      expect(JSON.stringify(p.data.widget)).not.toBe(JSON.stringify(full.data.widget));
      // Back to the full range: the original flame again.
      const back = await panel(pyro, "flame", { from: iso(FULL.from), to: iso(FULL.to) });
      expect((back.json as unknown as Payload).data.widget).toEqual(full.data.widget);
    },
    INGEST_TEST_MS,
  );

  it("a range with no profiles is an empty flame, not an error (D-115)", async () => {
    const r = await panel(pyro, "flame", {
      from: iso(FULL.from - 7200),
      to: iso(FULL.from - 3600),
    });
    expect(r.status, r.text.slice(0, 300)).toBe(200);
    const p = r.json as unknown as Payload;
    expect(p.data.widget.totals.value).toBe(0);
    expect(p.data.widget.unit).toBe("cpu-ns");
    expect(p.data.widget.nodes.length).toBeLessThanOrEqual(1);
  });

  it("an unreachable Pyroscope fails with a sanitized error: no URL, no secret", async () => {
    const r = await panel(pyro, "flame", { source: { cpu: "dead-pyro" } });
    expect([502, 504]).toContain(r.status);
    expect((r.json?.["error"] as { code: string }).code).toBe("F_UNREACHABLE");
    expect(r.text).not.toContain("http://");
    expect(r.text).not.toContain(SECRET);
  });
});

d("serve --live on pprof-http (needs scripts/it.sh test profiles)", () => {
  it("the page marks pprof-http panels timeless: 'Capture again' instead of a time picker", async () => {
    const r = await http(app.port, { method: "GET", path: `/?token=${app.token}` });
    expect(r.status).toBe(200);
    const m = /<script type="application\/json" id="miraviz-config">([\s\S]*?)<\/script>/.exec(
      r.text,
    );
    const cfg = JSON.parse(m?.[1] as string) as {
      live: {
        panels: Record<string, { timeless: boolean }>;
        entries: Record<string, { type: string; timeless: boolean }>;
      };
    };
    expect(cfg.live.panels).toEqual({ heap: { timeless: true }, cpu: { timeless: true } });
    expect(cfg.live.entries["cpu"]).toMatchObject({ type: "pprof-http", timeless: true });
    expect(r.text).toContain("Capture again");
    for (const bad of [SECRET, endpoints()["pprof-app"] as string])
      expect(r.text).not.toContain(bad);
  });

  it("capturing again re-fetches: a fresh cpu capture with Go frames, no time range", async () => {
    // A real re-fetch is a new 2 s capture of a live workload: the flame data differs between captures (a cached
    // or replayed payload would be byte-identical).
    const captures: string[] = [];
    for (let i = 0; i < 3; i++) {
      const r = await panel(app, "cpu", {});
      expect(r.status, r.text.slice(0, 300)).toBe(200);
      const p = r.json as unknown as Payload;
      expect(p.data.range).toBeNull();
      expect(p.data.widget.totals.value).toBeGreaterThan(0);
      expect(p.data.widget.names).toContain("main.work"); // roots every workload tick (main.fib can miss a 2 s capture)
      captures.push(JSON.stringify(p.data.widget));
    }
    expect(new Set(captures).size).toBeGreaterThan(1);
    await settleGoHeap();
    const h = (await panel(app, "heap", {})).json as unknown as Payload;
    expect(h.data.widget.unit).toBe("bytes");
    expect(h.data.widget.totals.value).toBeGreaterThanOrEqual(0); // in-use heap may be empty on this app
  });

  it("no response of either server carries the credential or a backend URL", () => {
    expect(responses.length).toBeGreaterThan(5);
    const e = endpoints();
    for (const text of [...responses, pyro.output(), app.output()]) {
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain(e["pyroscope"] as string);
      expect(text).not.toContain(e["pprof-app"] as string);
    }
  });
});

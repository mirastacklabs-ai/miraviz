// LG5 / M6: `serve --live` against containerised log backends. The server API is driven from the test (the page in a
// browser is task C1): a range change re-queries, the line cap flags truncation, and nothing secret is echoed.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CAP,
  SECRET,
  anchorS,
  backends,
  cleanup,
  countBy,
  counts,
  enabled,
  endpoints,
  http,
  iso,
  lines,
  logSpec,
  put,
  sourcesFile,
  startLive,
  tempDir,
  volumeByLevel,
  waitSeeded,
  within,
  type Backend,
  type Live,
  type PagePanel,
  type Res,
} from "./support.js";

let cwd: string;
const lives = new Map<string, Live>();
const responses: string[] = [];
const all = enabled ? backends() : [];

beforeAll(async () => {
  if (!enabled) return;
  await waitSeeded(all);
  cwd = tempDir("logs-live");
  put(cwd, ".gitignore", ".miraviz/\n");
  put(cwd, "miraviz.sources.json", sourcesFile());
  for (const b of all) {
    put(cwd, `${b.name}.miraviz.json`, logSpec(b));
    lives.set(b.name, await startLive(cwd, `${b.name}.miraviz.json`));
  }
}, 120_000);
afterAll(async () => {
  if (!enabled) return;
  for (const l of lives.values()) await l.stop();
  if (cwd) cleanup(cwd);
});

const d = describe.skipIf(!enabled);

interface Payload {
  config: { id: string; option?: { series?: Array<{ name?: string }> } };
  data: PagePanel & { range: { fromMs: number; toMs: number } | null };
}
async function panel(name: string, id: string, body: unknown = {}): Promise<Res> {
  const live = lives.get(name) as Live;
  const r = await http(live.port, { path: `/api/panels/${id}/data`, token: live.token, body });
  responses.push(r.text);
  return r;
}
function volume(p: Payload): Record<string, number> {
  const names = (p.config.option?.series ?? []).map((s) => s.name);
  const raw = volumeByLevel(names, p.data.seriesData);
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw)) out[k.toLowerCase()] = v;
  return out;
}

d("serve --live on log backends (needs scripts/it.sh test logs)", () => {
  it.each(all.map((b) => [b.name, b] as [string, Backend]))(
    "%s: spec.time returns every seeded line; the table is complete, the chart counts by level",
    async (name) => {
      // All 20k rows come back: the live cap is the 16 MiB LIVE_LOG_TABLE_MAX_BYTES budget plus maxLogLines (contracts §5.8, D-11).
      const t = await panel(name, "table");
      expect(t.status, t.text.slice(0, 300)).toBe(200);
      const tp = t.json as unknown as Payload;
      const w = tp.data.widget as NonNullable<PagePanel["widget"]>;
      expect(w.totalRows).toBe(lines.length);
      expect(w.rows).toHaveLength(lines.length);
      expect(w.truncated).toBe(false);
      expect(tp.data.truncation?.truncated).toBe(false);
      expect(w.rows[0]?.[0]).toBe((lines[lines.length - 1] as { ts: number }).ts);
      const v = await panel(name, "volume");
      expect(volume(v.json as unknown as Payload)).toEqual(counts);
    },
  );

  it.each(all.map((b) => [b.name] as [string]))(
    "%s: a different range re-queries: other lines, seeded counts for that window",
    async (name) => {
      // Windows with no line on an edge (the 1080 ms grid does not hit these instants).
      const mid = anchorS * 1000 - 3_600_000 + 137;
      const wins = [
        { from: mid - 1_800_000, to: mid },
        { from: mid - 5_400_000, to: mid - 3_600_000 },
      ];
      const seen: number[][] = [];
      for (const w of wins) {
        const want = within(w.from, w.to);
        const body = { from: iso(w.from / 1000), to: iso(w.to / 1000) };
        const t = await panel(name, "table", body);
        expect(t.status, t.text.slice(0, 300)).toBe(200);
        const tp = t.json as unknown as Payload;
        expect(tp.data.range).toEqual({ fromMs: w.from, toMs: w.to });
        const rows = (tp.data.widget as NonNullable<PagePanel["widget"]>).rows;
        expect(rows.map((r) => r[0])).toEqual(want.map((l) => l.ts).reverse());
        seen.push(rows.map((r) => r[0]));
        const v = await panel(name, "volume", body);
        expect(volume(v.json as unknown as Payload)).toEqual(countBy(want));
      }
      const first = new Set(seen[0]);
      expect(seen[1]?.some((t) => first.has(t))).toBe(false);
    },
  );

  it.each(all.map((b) => [b.name] as [string]))(
    "%s: the line cap keeps the newest lines and flags truncation in the response",
    async (name) => {
      const t = await panel(name, "table", { source: { lines: `${name}-cap` } });
      expect(t.status, t.text.slice(0, 300)).toBe(200);
      const tp = t.json as unknown as Payload;
      expect(tp.data.truncation?.truncated).toBe(true);
      expect(tp.data.truncation?.hits.map((h) => h.limit)).toContain("maxLogLines");
      const w = tp.data.widget as NonNullable<PagePanel["widget"]>;
      expect(w.rows).toHaveLength(CAP);
      expect(w.rows.map((r) => r[0])).toEqual(
        lines
          .slice(-CAP)
          .map((l) => l.ts)
          .reverse(),
      );
      expect(tp.data.notices?.join(" ")).toContain("truncated");
      expect(tp.data.warnings?.length ?? 0).toBeGreaterThan(0);
    },
  );

  it("an unreachable source fails with a sanitized 502/504 (host only), no URL or secret", async () => {
    const first = (all[0] as Backend).name;
    const r = await panel(first, "table", { source: { lines: "dead" } });
    expect([502, 504]).toContain(r.status);
    expect((r.json?.["error"] as { code: string }).code).toBe("F_UNREACHABLE");
    expect(r.text).not.toContain("http://");
    expect(r.text).not.toContain(SECRET);
  });
});

d("serve --live: no secrets, no backend addresses (needs scripts/it.sh test logs)", () => {
  it("the live page, the API responses and the server output carry no credential or backend URL", async () => {
    const e = Object.values(endpoints());
    for (const [name, live] of lives) {
      const page = await http(live.port, { method: "GET", path: `/?token=${live.token}` });
      expect(page.status, name).toBe(200);
      expect(page.text).toContain("connect-src 'self'");
      responses.push(page.text);
      const rest = live.output().slice(live.output().indexOf("\n") + 1);
      expect(rest).not.toContain(SECRET);
      expect(rest).not.toContain(live.token);
    }
    expect(responses.length).toBeGreaterThan(all.length * 3);
    for (const text of responses) {
      expect(text).not.toContain(SECRET);
      for (const url of e) expect(text).not.toContain(url);
    }
  });
});

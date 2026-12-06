// LG5 / M6: fetch -> snapshot -> render against containerised Loki, VictoriaLogs, Elasticsearch and OpenSearch
// (the `logs` compose profile; `logs-compat` for ES 8 / OpenSearch 2). Values are asserted against the seeded data.
import { existsSync, readFileSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CAP,
  FULL,
  SECRET,
  backends,
  cleanup,
  cli,
  counts,
  enabled,
  iso,
  lines,
  logSpec,
  needle,
  put,
  sourcesFile,
  tempDir,
  volumeByLevel,
  waitSeeded,
  type Backend,
  type Entry,
  type PagePanel,
} from "./support.js";

let cwd: string;
const all = enabled ? backends() : [];

beforeAll(async () => {
  if (!enabled) return;
  await waitSeeded(all);
  cwd = tempDir("logs-fetch");
  put(cwd, ".gitignore", ".miraviz/\n");
  put(cwd, "miraviz.sources.json", sourcesFile());
  for (const b of all) put(cwd, `${b.name}.miraviz.json`, logSpec(b));
}, 120_000);
afterAll(() => {
  if (enabled) cleanup(cwd);
});

const d = describe.skipIf(!enabled);

interface Snap {
  miravizSnapshot: number;
  source?: string;
  data: { kind: string; entries?: Entry[]; series?: unknown[] };
}
function readSnap(name: string, id = "lines"): { text: string; snap: Snap } {
  const file = join(cwd, ".miraviz/snapshots", name, `${id}.json`);
  expect(existsSync(file), file).toBe(true);
  const text = readFileSync(file, "utf8");
  return { text, snap: JSON.parse(text) as Snap };
}
function pageOf(html: string): {
  panels: Record<string, PagePanel>;
  config: { panels: Array<{ id: string; option?: { series?: Array<{ name?: string }> } }> };
} {
  const grab = (id: string): unknown => {
    const m = new RegExp(`<script type="application/json" id="${id}">([\\s\\S]*?)</script>`).exec(
      html,
    );
    expect(m, id).not.toBeNull();
    return JSON.parse((m as RegExpExecArray)[1] as string);
  };
  const data = grab("miraviz-data") as { panels: Record<string, PagePanel> };
  const config = grab("miraviz-config") as {
    panels: Array<{ id: string; option?: { series?: Array<{ name?: string }> } }>;
  };
  return { panels: data.panels, config };
}
const seriesNames = (
  config: { panels: Array<{ id: string; option?: { series?: Array<{ name?: string }> } }> },
  id: string,
): Array<string | undefined> =>
  (config.panels.find((p) => p.id === id)?.option?.series ?? []).map((s) => s.name);

d("logs fetch -> snapshot -> render (needs scripts/it.sh test logs)", () => {
  it.each(all.map((b) => [b.name, b] as [string, Backend]))(
    "%s: fetch writes a log snapshot equal to the seeded data",
    (name) => {
      const spec = `${name}.miraviz.json`;
      const f = cli(cwd, ["fetch", spec]);
      expect(f.code, f.out + f.err).toBe(0);
      expect(f.json["ok"]).toBe(true);
      expect((f.json["entries"] as Array<{ count: number }>)[0]?.count).toBe(lines.length);

      const { text, snap } = readSnap(name);
      expect(snap.miravizSnapshot).toBe(1);
      expect(snap.data.kind).toBe("log");
      // No credential and no backend address in the snapshot.
      expect(text).not.toContain(SECRET);
      expect(text).not.toMatch(/127\.0\.0\.1/);
      expect(text).toContain(`"source":"${name}"`);

      const entries = snap.data.entries as Entry[];
      expect(entries).toHaveLength(lines.length);
      // Counts per level equal the seeded counts.
      const got: Record<string, number> = {};
      for (const e of entries) got[e.level.toLowerCase()] = (got[e.level.toLowerCase()] ?? 0) + 1;
      expect(got).toEqual(counts);
      // Every line: same instant, level, service and message.
      const byTs = new Map(entries.map((e) => [e.ts, e]));
      expect(byTs.size).toBe(lines.length);
      for (const l of lines) {
        const e = byTs.get(l.ts);
        expect(e, `ts ${l.ts}`).toBeDefined();
        if (e === undefined) continue;
        expect(e.message, `message at ${l.ts}`).toBe(l.message);
        expect(e.level.toLowerCase(), `level at ${l.ts}`).toBe(l.level);
        expect(e.labels["service"], `service at ${l.ts}`).toBe(l.service);
      }
      // Newest first, and the one line with the needle.
      expect(entries[0]?.ts).toBe((lines[lines.length - 1] as { ts: number }).ts);
      const hits = entries.filter((e) => e.message.includes(needle.text));
      expect(hits).toHaveLength(1);
      expect(hits[0]?.ts).toBe(needle.line.ts);
      expect(hits[0]?.message).toBe(needle.line.message);
    },
  );

  it.each(all.map((b) => [b.name] as [string]))(
    "%s: render needs no network; the volume chart counts every line, the table the newest",
    (name) => {
      const spec = `${name}.miraviz.json`;
      const out = join(cwd, `out-${name}`);
      // render works from the snapshots alone: with the sources file gone it has no endpoint to call (D-06).
      renameSync(join(cwd, "miraviz.sources.json"), join(cwd, "sources.off"));
      let r;
      try {
        r = cli(cwd, ["render", spec, "--html", "--svg", "--out", out]);
      } finally {
        renameSync(join(cwd, "sources.off"), join(cwd, "miraviz.sources.json"));
      }
      expect(r.code, r.out + r.err).toBe(0);
      expect(readdirSync(out).sort()).toEqual([`${name}.html`, `${name}.svg`]);
      const html = readFileSync(join(out, `${name}.html`), "utf8");
      expect(html).not.toContain(SECRET);
      expect(html).not.toMatch(/127\.0\.0\.1/);
      const page = pageOf(html);

      const vol = page.panels["volume"] as PagePanel;
      const perLevel = volumeByLevel(seriesNames(page.config, "volume"), vol.seriesData);
      const normal: Record<string, number> = {};
      for (const [k, v] of Object.entries(perLevel)) normal[k.toLowerCase()] = v;
      expect(normal).toEqual(counts);

      // 20 000 lines: the table holds the newest 10 000 and says so (D-11).
      const tbl = (page.panels["table"] as PagePanel).widget as NonNullable<PagePanel["widget"]>;
      expect(tbl.totalRows).toBe(lines.length);
      expect(tbl.rows).toHaveLength(10_000);
      expect(tbl.truncated).toBe(true);
      expect((page.panels["table"] as PagePanel).notices).toContain(
        "showing 10,000 of 20,000 lines",
      );
      const newest = lines.slice(-10_000).reverse();
      const rows = tbl.rows;
      expect(rows[0]?.[0]).toBe((newest[0] as { ts: number }).ts);
      expect(rows[rows.length - 1]?.[0]).toBe((newest[newest.length - 1] as { ts: number }).ts);
      for (let i = 0; i < rows.length; i += 97)
        expect(rows[i]?.[2], `row ${i}`).toBe((newest[i] as { message: string }).message);
      const svg = readFileSync(join(out, `${name}.svg`), "utf8");
      expect(svg).not.toContain(SECRET);
    },
  );

  it.each(all.map((b) => [b.name, b] as [string, Backend]))(
    "%s: the line cap truncates the newest lines and flags it, never silently",
    (name, b) => {
      put(cwd, `cap-${name}.miraviz.json`, logSpec({ ...b, name: `${name}-cap` }));
      const f = cli(cwd, ["fetch", `cap-${name}.miraviz.json`]);
      expect(f.code, f.out + f.err).toBe(0);
      const { snap } = readSnap(`cap-${name}`);
      const entries = snap.data.entries as Entry[];
      expect(entries).toHaveLength(CAP);
      const newest = lines.slice(-CAP).reverse();
      expect(entries.map((e) => e.ts)).toEqual(newest.map((l) => l.ts));
      const trunc = (snap.data as unknown as { truncation: { truncated: boolean } }).truncation;
      expect(trunc.truncated).toBe(true);
      // render warns instead of hiding it
      const r = cli(cwd, ["render", `cap-${name}.miraviz.json`, "--html", "--out", join(cwd, "o")]);
      expect(r.code, r.out + r.err).toBe(0);
      const html = readFileSync(join(cwd, "o", `cap-${name}.html`), "utf8");
      const page = pageOf(html);
      expect((page.panels["table"] as PagePanel).truncation?.truncated).toBe(true);
      expect((page.panels["table"] as PagePanel).notices?.join(" ")).toContain("truncated");
    },
  );

  it.each(all.map((b) => [b.name] as [string]))("%s: sources test reports ok", (name) => {
    const r = cli(cwd, ["sources", "test", name]);
    expect(r.code, r.out + r.err).toBe(0);
    expect(r.json["ok"]).toBe(true);
    expect(r.out + r.err).not.toContain(SECRET);
  });

  it.each(all.map((b) => [b.name, b] as [string, Backend]))(
    "%s: a query that matches nothing fetches an empty dataset (not an error)",
    (name, b) => {
      const empty =
        b.type === "loki"
          ? { expr: '{service="no-such-service-lg5"}' }
          : b.type === "victorialogs"
            ? { expr: "no_such_word_lg5" }
            : { ...b.query, query: { term: { service: "no-such-service-lg5" } } };
      put(
        cwd,
        `empty-${name}.miraviz.json`,
        logSpec(b, { data: { lines: { source: b.name, query: empty } } }),
      );
      const f = cli(cwd, ["fetch", `empty-${name}.miraviz.json`]);
      expect(f.code, f.out + f.err).toBe(0);
      expect((f.json["entries"] as Array<{ count: number }>)[0]?.count).toBe(0);
    },
  );
});

// D-86: a LogQL / LogsQL metric query snapshot holds metric data and round-trips through render.
const metricBackends = all.filter((b) => b.metricQuery !== undefined);
// logs-compat (ES 8 / OpenSearch 2) has no metric-query backend: the suite is skipped there.
describe.skipIf(!enabled || metricBackends.length === 0)(
  "logs metric queries (D-86): snapshot kind is metric and round-trips (needs scripts/it.sh test logs)",
  () => {
    const STEP_MS = 300_000;
    const metricSpec = (b: Backend): Record<string, unknown> => {
      const base = logSpec(b, {}, FULL);
      return {
        ...base,
        time: { ...(base["time"] as object), step: "5m" },
        data: { lines: { source: b.name, query: b.metricQuery } },
        panels: [
          {
            id: "volume",
            title: "Log volume by level",
            intent: "log-volume",
            data: "lines",
            chart: "bar",
            rationale: "Per-level counts computed by the backend.",
          },
        ],
      };
    };
    it.each(metricBackends.map((b) => [b.name, b] as [string, Backend]))(
      "%s: fetch -> metric snapshot -> render, values equal the seeded counts",
      (name, b) => {
        put(cwd, `metric-${name}.miraviz.json`, metricSpec(b));
        const f = cli(cwd, ["fetch", `metric-${name}.miraviz.json`]);
        expect(f.code, f.out + f.err).toBe(0);
        const { text, snap } = readSnap(`metric-${name}`);
        expect(snap.data.kind).toBe("metric");
        expect(text).not.toContain(SECRET);
        const series = snap.data.series as Array<{
          labels: Record<string, string>;
          points: Array<[number, number | null]>;
        }>;
        expect(series.length).toBeGreaterThanOrEqual(4);
        const sums: Record<string, number> = {};
        const want: Record<string, number> = {};
        for (const s of series) {
          const lvl = (s.labels["level"] ?? "").toLowerCase();
          expect(s.points.length, `series ${lvl} has points`).toBeGreaterThan(0);
          for (const [t, v] of s.points) {
            sums[lvl] = (sums[lvl] ?? 0) + (v ?? 0);
            if (b.type === "loki") {
              // count_over_time[5m] at t: lines in (t - 5 min, t]
              const w = lines.filter(
                (l) => l.level === lvl && l.ts > t - STEP_MS && l.ts <= t,
              ).length;
              expect(v, `${lvl}@${iso(t / 1000)}`).toBe(w);
              want[lvl] = (want[lvl] ?? 0) + w;
            }
          }
        }
        for (const [lvl, n] of Object.entries(sums)) expect(n, `${lvl} sum`).toBeGreaterThan(0);
        expect(Object.keys(sums).sort()).toEqual(Object.keys(counts).sort());
        // Loki: totals equal the seeded lines in the covered windows; VictoriaLogs buckets cover the whole range.
        expect(sums).toEqual(b.type === "loki" ? want : counts);

        // render from the snapshot alone
        const r = cli(cwd, [
          "render",
          `metric-${name}.miraviz.json`,
          "--html",
          "--out",
          join(cwd, "mo"),
        ]);
        expect(r.code, r.out + r.err).toBe(0);
        const html = readFileSync(join(cwd, "mo", `metric-${name}.html`), "utf8");
        expect(html).not.toContain(SECRET);
        const page = pageOf(html);
        const vol = page.panels["volume"] as PagePanel;
        expect((vol.seriesData ?? []).length).toBeGreaterThanOrEqual(4);
      },
    );
  },
);

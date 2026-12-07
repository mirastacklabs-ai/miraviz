// TR5 / M5: `serve --live` against every trace backend. The panel API is driven over HTTP (the page in a browser is
// task C1): the body is empty or a time range, a range change re-queries the backend, and nothing secret leaks.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  BACKENDS,
  BIG,
  EMPTY_FROM_S,
  EMPTY_TO_S,
  NARROW_COUNT,
  NARROW_FROM_S,
  NARROW_IDS,
  SECRET,
  TO_S,
  TRACES,
  cleanup,
  enabled,
  endpoints,
  http,
  iso,
  put,
  sourcesFile,
  startLive,
  seedName,
  tableRows,
  tempDir,
  waitSeeded,
  traceSpec,
  type Live,
  type Res,
  type Table,
  type Wf,
} from "./support.js";
import { BIG_TRACE_SPANS, N_TRACES } from "../seed/common.mjs";

let cwd: string;
const lives = new Map<string, Live>();
const responses: string[] = [];

beforeAll(async () => {
  if (!enabled) return;
  await waitSeeded();
  cwd = tempDir("live");
  put(cwd, ".gitignore", ".miraviz/\n");
  put(cwd, "miraviz.sources.json", sourcesFile());
  for (const b of BACKENDS) {
    put(cwd, `${b.name}.miraviz.json`, traceSpec({ source: b.name, search: b.search }));
    lives.set(b.name, await startLive(cwd, `${b.name}.miraviz.json`));
  }
});
afterAll(async () => {
  if (!enabled) return;
  for (const l of lives.values()) await l.stop();
  if (cwd) cleanup(cwd);
});

const d = describe.skipIf(!enabled);

interface PanelResp {
  config: { id: string; widget: string };
  data: { widget: Wf | Table; range: { fromMs: number; toMs: number } | null; notices: string[] };
}
async function panel(name: string, id: string, body: unknown): Promise<Res> {
  const live = lives.get(name) as Live;
  const r = await http(live.port, { path: `/api/panels/${id}/data`, token: live.token, body });
  responses.push(r.text);
  return r;
}

for (const b of BACKENDS)
  d(`serve --live: ${b.name} (needs scripts/it.sh test traces)`, () => {
    const name = b.name;
    it("the page carries the live CSP and no credentials or backend URLs", async () => {
      const live = lives.get(name) as Live;
      const r = await http(live.port, { method: "GET", path: `/?token=${live.token}` });
      responses.push(r.text);
      expect(r.status).toBe(200);
      expect(r.text).toContain("connect-src 'self'");
      const e = endpoints();
      for (const bad of [SECRET, ...Object.values(e), "127.0.0.1:1"])
        expect(r.text).not.toContain(bad);
    });

    it("an empty body uses spec.time: the trace list holds the 50 seeded traces", async () => {
      const r = await panel(name, "p-list", {});
      expect(r.status, r.text).toBe(200);
      const p = r.json as unknown as PanelResp;
      expect(p.config.id).toBe("p-list");
      const rows = tableRows(p.data.widget as Table);
      expect(rows).toHaveLength(N_TRACES);
      expect(new Set(rows.map((x) => x["traceId"]))).toEqual(new Set(TRACES.map((t) => t.traceId)));
    });

    it("the waterfall of the live search is the seeded 1000-span trace", async () => {
      const p = (await panel(name, "p-wf", {})).json as unknown as PanelResp;
      const wf = p.data.widget as Wf;
      expect(wf.traceId).toBe(BIG.traceId);
      expect(wf.spans).toHaveLength(BIG_TRACE_SPANS);
      expect(wf.durationUs).toBe(900_000);
      expect(wf.spans[0]?.name).toBe(seedName(b, "GET /checkout"));
    });

    it("a narrower range re-queries the backend and returns only the traces inside it", async () => {
      const wide = (await panel(name, "p-list", { from: iso(NARROW_FROM_S - 3000), to: iso(TO_S) }))
        .json as unknown as PanelResp;
      const narrow = (await panel(name, "p-list", { from: iso(NARROW_FROM_S), to: iso(TO_S) }))
        .json as unknown as PanelResp;
      expect(narrow.data.range).toEqual({ fromMs: NARROW_FROM_S * 1000, toMs: TO_S * 1000 });
      expect(wide.data.range?.fromMs).toBe((NARROW_FROM_S - 3000) * 1000);
      const wideRows = tableRows(wide.data.widget as Table);
      const rows = tableRows(narrow.data.widget as Table);
      expect(wideRows).toHaveLength(N_TRACES);
      expect(rows).toHaveLength(NARROW_COUNT);
      expect(new Set(rows.map((x) => x["traceId"]))).toEqual(NARROW_IDS);
    });

    it("the by-id panel returns the same trace whatever the range (a trace id is not time bound)", async () => {
      const p = (await panel(name, "p-id", { from: iso(NARROW_FROM_S), to: iso(TO_S) }))
        .json as unknown as PanelResp;
      const wf = p.data.widget as Wf;
      expect(wf.traceId).toBe(BIG.traceId);
      expect(wf.spans).toHaveLength(BIG_TRACE_SPANS);
    });

    it("an empty window returns an empty trace list, not an error", async () => {
      const r = await panel(name, "p-list", { from: iso(EMPTY_FROM_S), to: iso(EMPTY_TO_S) });
      expect(r.status, r.text).toBe(200);
      expect(tableRows((r.json as unknown as PanelResp).data.widget as Table)).toEqual([]);
    });
  });

d(
  "serve --live: secrets and rejections, all trace backends (needs scripts/it.sh test traces)",
  () => {
    it("an unreachable source fails with a sanitized 502/504 (no URL, no secret)", async () => {
      const live = lives.get("jaeger-current") as Live;
      const r = await http(live.port, {
        path: "/api/panels/p-list/data",
        token: live.token,
        body: { source: { search: "dead" } },
      });
      responses.push(r.text);
      expect([502, 504]).toContain(r.status);
      expect((r.json?.["error"] as { code: string }).code).toBe("F_UNREACHABLE");
      expect(r.text).not.toContain("http://");
      expect(r.text).not.toContain(SECRET);
    });

    it("a source override re-queries another backend with the same trace data", async () => {
      // Same panel, data entry `search` answered by VictoriaTraces instead of current Jaeger.
      const live = lives.get("jaeger-current") as Live;
      const r = await http(live.port, {
        path: "/api/panels/p-wf/data",
        token: live.token,
        body: { source: { search: "vt" } },
      });
      responses.push(r.text);
      expect(r.status, r.text).toBe(200);
      const wf = (r.json as unknown as PanelResp).data.widget as Wf;
      expect(wf.traceId).toBe(BIG.traceId);
      expect(wf.spans).toHaveLength(BIG_TRACE_SPANS);
    });

    it("the dummy secret and backend URLs appear in no response and not in any server output", () => {
      const e = endpoints();
      expect(responses.length).toBeGreaterThan(30);
      for (const text of responses) {
        expect(text).not.toContain(SECRET);
        for (const url of Object.values(e)) expect(text).not.toContain(url);
      }
      for (const live of lives.values()) {
        const rest = live.output().slice(live.output().indexOf("\n") + 1);
        expect(rest).not.toContain(SECRET);
        expect(rest).not.toContain(live.token);
      }
    });
  },
);

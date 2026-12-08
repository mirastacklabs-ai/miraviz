// D2 (D-168): `miraviz sources discover` against Prometheus and VictoriaMetrics (the `metrics` compose profile).
import { readdirSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  SECRET,
  anchorS,
  cleanup,
  cli,
  enabled,
  iso,
  put,
  sourcesFile,
  tempDir,
} from "./support.js";
import { CODES, SERVICES } from "../seed/common.mjs";

let cwd: string;
beforeAll(() => {
  if (!enabled) return;
  cwd = tempDir("discover");
  put(cwd, "miraviz.sources.json", sourcesFile());
});
afterAll(() => {
  if (enabled) cleanup(cwd);
});

const RANGE = ["--from", iso(anchorS - 3600), "--to", iso(anchorS)];
interface Doc {
  ok: boolean;
  kind: string;
  names: string[];
  count: number;
  truncated: boolean;
}
function discover(args: string[]): Doc {
  const r = cli(cwd, ["sources", "discover", ...args, ...RANGE]);
  expect(r.code, r.out + r.err).toBe(0);
  expect(r.out + r.err).not.toContain(SECRET);
  return r.json as unknown as Doc;
}

describe.skipIf(!enabled)(
  "sources discover: Prometheus and VictoriaMetrics (needs scripts/it.sh test metrics)",
  () => {
    it.each(["prom", "vm"])("%s: metric names, labels and label values", (src) => {
      const m = discover([src]);
      expect(m.kind).toBe("metrics");
      for (const n of [
        "app_queue_depth",
        "http_request_duration_seconds_bucket",
        "http_request_duration_seconds_count",
        "http_request_duration_seconds_sum",
        "http_requests_total",
      ])
        expect(m.names).toContain(n);
      expect(m.names).toEqual([...m.names].sort());

      const l = discover([src, "--kind", "labels", "--match", "http_requests_total"]);
      expect(l.names).toEqual(expect.arrayContaining(["__name__", "code", "service"]));
      expect(l.names).not.toContain("le");

      const s = discover([
        src,
        "--kind",
        "label-values",
        "--label",
        "service",
        "--match",
        "app_queue_depth",
      ]);
      expect(s).toMatchObject({ names: SERVICES, count: 12, truncated: false });
      const c = discover([src, "--kind", "label-values", "--label", "code"]);
      expect(c.names).toEqual(CODES);

      const cut = discover([src, "--kind", "label-values", "--label", "service", "--limit", "3"]);
      // Which names a backend keeps under its own limit is backend-defined (Prometheus: the first, sorted;
      // VictoriaMetrics: any subset), so only the count, the order and the flag are fixed (D-172).
      expect(cut).toMatchObject({ count: 3, truncated: true });
      expect(cut.names).toEqual([...cut.names].sort());
      for (const n of cut.names) expect(SERVICES).toContain(n);
    });

    it("a bad selector is F_QUERY (exit 4); a dead source is F_UNREACHABLE; nothing is written", () => {
      const bad = cli(cwd, ["sources", "discover", "prom", "--match", "{{", ...RANGE]);
      expect(bad.code, bad.out).toBe(4);
      expect((bad.json["diagnostics"] as Array<{ code: string }>)[0]?.code).toBe("F_QUERY");
      const dead = cli(cwd, ["sources", "discover", "dead", ...RANGE]);
      expect(dead.code).toBe(4);
      expect((dead.json["diagnostics"] as Array<{ code: string }>)[0]?.code).toBe("F_UNREACHABLE");
      expect(dead.out).not.toContain(SECRET);
      expect(readdirSync(cwd)).toEqual(["miraviz.sources.json"]);
    });
  },
);

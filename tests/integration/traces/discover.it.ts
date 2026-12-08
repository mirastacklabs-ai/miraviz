// D2 (D-168): `miraviz sources discover` against Jaeger 2.15 / 2.23, VictoriaTraces, Tempo and Zipkin (`traces` profile).
import { readdirSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  BACKENDS,
  SECRET,
  anchorS,
  cleanup,
  cli,
  enabled,
  iso,
  put,
  sourcesFile,
  tempDir,
  waitSeeded,
} from "./support.js";
import { TRACE_SERVICES } from "../seed/common.mjs";

let cwd: string;
beforeAll(async () => {
  if (!enabled) return;
  await waitSeeded();
  cwd = tempDir("discover");
  put(cwd, "miraviz.sources.json", sourcesFile());
}, 600_000);
afterAll(() => {
  if (enabled) cleanup(cwd);
});

const RANGE = ["--from", iso(anchorS - 3600), "--to", iso(anchorS + 300)];
interface Doc {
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
  "sources discover: trace backends (needs scripts/it.sh test traces)",
  () => {
    it.each(BACKENDS.map((b) => [b.name, b.lowerNames === true] as const))(
      "%s: services and the operations of svc-00",
      (src, lower) => {
        const s = discover([src]);
        // Jaeger also lists its own self-tracing service ("jaeger").
        expect(s.names.filter((n) => n.startsWith("svc-"))).toEqual(TRACE_SERVICES);
        const o = discover([src, "--kind", "operations", "--service", "svc-00"]);
        expect(o.names).toContain(lower ? "get /checkout" : "GET /checkout");
        expect(o.names).toEqual([...o.names].sort());
      },
    );

    it("tempo: scoped tag names, tag values and operations without --service", () => {
      const t = discover(["tempo", "--kind", "labels"]);
      expect(t.names).toEqual(expect.arrayContaining(["name", "resource.service.name"]));
      const v = discover(["tempo", "--kind", "label-values", "--label", "resource.service.name"]);
      expect(v.names).toEqual(TRACE_SERVICES);
      expect(discover(["tempo", "--kind", "operations"]).names).toContain("GET /checkout");
      const cut = discover(["tempo", "--limit", "2"]);
      // Tempo keeps any subset under its own limit (D-172): only the count, the order and the flag are fixed.
      expect(cut).toMatchObject({ count: 2, truncated: true });
      expect(cut.names).toEqual([...cut.names].sort());
      for (const n of cut.names) expect(TRACE_SERVICES).toContain(n);
    });

    it("a dead source is F_UNREACHABLE (exit 4); nothing is written", () => {
      const r = cli(cwd, ["sources", "discover", "dead", ...RANGE]);
      expect(r.code).toBe(4);
      expect((r.json["diagnostics"] as Array<{ code: string }>)[0]?.code).toBe("F_UNREACHABLE");
      expect(readdirSync(cwd)).toEqual(["miraviz.sources.json"]);
    });
  },
);

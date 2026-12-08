// D2 (D-168): `miraviz sources discover` against Pyroscope and the Go pprof-app (`profiles` compose profile).
import { readdirSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CPU_TYPE,
  PROFILE_APP,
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

let cwd: string;
beforeAll(() => {
  if (!enabled) return;
  cwd = tempDir("discover");
  put(cwd, "miraviz.sources.json", sourcesFile());
});
afterAll(() => {
  if (enabled) cleanup(cwd);
});

const RANGE = ["--from", iso(anchorS - 1800), "--to", iso(anchorS + 60)];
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
  "sources discover: Pyroscope and pprof-http (needs scripts/it.sh test profiles)",
  () => {
    it("pyroscope: profile types, label names and label values", async () => {
      // Pyroscope ingests asynchronously: retry for up to 90 s until the seeded profile type is listed.
      let types: Doc = { names: [], count: 0, truncated: false };
      for (let i = 0; i < 45 && !types.names.includes(CPU_TYPE); i++) {
        types = discover(["pyro"]);
        if (!types.names.includes(CPU_TYPE)) await new Promise((r) => setTimeout(r, 2000));
      }
      expect(types.names).toContain(CPU_TYPE);
      expect(discover(["pyro", "--kind", "labels"]).names).toContain("service_name");
      const v = discover([
        "pyro",
        "--kind",
        "label-values",
        "--label",
        "service_name",
        "--match",
        '{env="it"}',
      ]);
      expect(v.names).toEqual([PROFILE_APP]);
    }, 120_000);

    it("pprof-http: the fixed profile list, no request needed", () => {
      expect(discover(["app"]).names).toEqual([
        "allocs",
        "block",
        "cpu",
        "goroutine",
        "heap",
        "mutex",
      ]);
    });

    it("a dead source is F_UNREACHABLE (exit 4); nothing is written", () => {
      const r = cli(cwd, ["sources", "discover", "dead-pyro", ...RANGE]);
      expect(r.code).toBe(4);
      expect((r.json["diagnostics"] as Array<{ code: string }>)[0]?.code).toBe("F_UNREACHABLE");
      expect(readdirSync(cwd)).toEqual(["miraviz.sources.json"]);
    });
  },
);

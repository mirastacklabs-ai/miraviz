// D2 (D-168): `miraviz sources discover` against every log backend of the running profile (`logs` or `logs-compat`).
import { readdirSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  SECRET,
  anchorS,
  backends,
  cleanup,
  cli,
  enabled,
  iso,
  put,
  sourcesFile,
  tempDir,
} from "./support.js";
import { LEVELS, SERVICES, WINDOW_S } from "../seed/common.mjs";

let cwd: string;
beforeAll(() => {
  if (!enabled) return;
  cwd = tempDir("discover");
  put(cwd, "miraviz.sources.json", sourcesFile());
});
afterAll(() => {
  if (enabled) cleanup(cwd);
});

const RANGE = ["--from", iso(anchorS - WINDOW_S - 60), "--to", iso(anchorS + 60)];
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
const SORTED_LEVELS = [...LEVELS].sort();
const all = enabled ? backends() : [];

describe.skipIf(!enabled)(
  "sources discover: log backends (needs scripts/it.sh test logs|logs-compat)",
  () => {
    it.each(all.filter((b) => b.type === "loki").map((b) => b.name))(
      "%s: labels and label values",
      (src) => {
        expect(discover([src]).names).toEqual(expect.arrayContaining(["level", "service"]));
        expect(discover([src, "--kind", "label-values", "--label", "level"]).names).toEqual(
          SORTED_LEVELS,
        );
        const s = discover([
          src,
          "--kind",
          "label-values",
          "--label",
          "service",
          "--match",
          '{level="error"}',
        ]);
        expect(s.names).toEqual(SERVICES);
      },
    );

    it.each(all.filter((b) => b.type === "victorialogs").map((b) => b.name))(
      "%s: field names, field values and streams",
      (src) => {
        expect(discover([src]).names).toEqual(expect.arrayContaining(["_msg", "level", "service"]));
        expect(discover([src, "--kind", "label-values", "--label", "level"]).names).toEqual(
          SORTED_LEVELS,
        );
        const st = discover([src, "--kind", "logs"]);
        expect(st.count).toBe(SERVICES.length * LEVELS.length);
        expect(st.names[0]).toMatch(/^\{.*service="svc-00".*\}$|^\{.*level=.*\}$/);
        const cut = discover([src, "--kind", "label-values", "--label", "service", "--limit", "5"]);
        expect(cut).toMatchObject({ count: 5, truncated: true });
      },
    );

    it.each(all.filter((b) => b.type === "elasticsearch").map((b) => b.name))(
      "%s: indices and mapped field names",
      (src) => {
        expect(discover([src, "--kind", "logs"]).names).toContain("miraviz-logs");
        const f = discover([src, "--match", "miraviz-logs"]);
        expect(f.names).toEqual(
          expect.arrayContaining(["@timestamp", "level", "message", "service"]),
        );
        expect(f.names.some((n) => n.startsWith("_"))).toBe(false);
      },
    );

    it("an unsupported kind is E_USAGE; nothing is written", () => {
      const first = all[0];
      if (first === undefined) return;
      const r = cli(cwd, ["sources", "discover", first.name, "--kind", "services"]);
      expect(r.code).toBe(2);
      expect((r.json["diagnostics"] as Array<{ code: string }>)[0]?.code).toBe("E_USAGE");
      expect(readdirSync(cwd)).toEqual(["miraviz.sources.json"]);
    });
  },
);

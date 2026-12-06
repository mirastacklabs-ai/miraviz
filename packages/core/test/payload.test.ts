import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { hydrateOption, joinOption, splitOption, type EChartsOptionJson } from "../src/index.js";

const option: EChartsOptionJson = {
  animation: false,
  series: [
    {
      id: "s0",
      name: "a",
      data: [
        [1, 2],
        [3, null],
      ],
    },
    { id: "s1", name: "b", data: [] },
    { id: "s2", name: "c" },
  ],
};

type Series = Array<Record<string, unknown>>;

describe("splitOption / joinOption", () => {
  it("moves series data out and back, without mutating the input", () => {
    const copy = JSON.stringify(option);
    const { option: o, seriesData } = splitOption(option);
    expect(JSON.stringify(option)).toBe(copy);
    expect(seriesData).toEqual([
      [
        [1, 2],
        [3, null],
      ],
      [],
      [],
    ]);
    expect(JSON.stringify(o)).not.toContain('"data"');
    expect(o["animation"]).toBe(false);
    const joined = joinOption(o, seriesData);
    expect((joined["series"] as Series)[0]?.["data"]).toEqual([
      [1, 2],
      [3, null],
    ]);
    expect((joined["series"] as Series)[0]?.["id"]).toBe("s0");
  });
  it("handles an option without series", () => {
    expect(splitOption({ a: 1 })).toEqual({ option: { a: 1 }, seriesData: [] });
    expect(joinOption({ a: 1 }, [])).toEqual({ a: 1 });
  });
});

describe("hydrateOption", () => {
  type Fn = (v: unknown) => string;
  const h = hydrateOption({
    a: { axisLabel: { formatter: "$mv:value:seconds" } },
    b: ["$mv:time", "$mv:time:day", "$mv:value", "plain", "$mv:bogus", "$mv:value:a:b", 3, null],
    tip: { formatter: "$mv:tooltip:bytes" },
  }) as {
    a: { axisLabel: { formatter: Fn } };
    b: Array<Fn | string | number | null>;
    tip: { formatter: Fn };
  };

  it("swaps value, time and tooltip placeholders for functions and leaves other strings", () => {
    expect(h.a.axisLabel.formatter(0.0123)).toBe("12.3 ms");
    expect((h.b[0] as Fn)(Date.UTC(2026, 0, 2, 3, 4, 5))).toBe("2026-01-02 03:04:05");
    expect((h.b[1] as Fn)(Date.UTC(2026, 0, 2))).toBe("2026-01-02");
    expect((h.b[2] as Fn)(1500)).toBe("1.5k");
    expect(h.b.slice(3)).toEqual(["plain", "$mv:bogus", "$mv:value:a:b", 3, null]);
  });
  it("tooltip escapes every data-derived string", () => {
    const out = h.tip.formatter([
      {
        marker: "<i></i>",
        seriesName: "<img src=x onerror=alert(1)>",
        value: [1, 2048],
        axisValue: 0,
      },
      { seriesName: "a&b", value: null },
    ]);
    expect(out).toBe(
      "1970-01-01 00:00:00<br/><i></i>&lt;img src=x onerror=alert(1)&gt;: 2 KiB<br/>a&amp;b: –",
    );
    expect(h.tip.formatter({ seriesName: "x", value: "<b>" })).toBe("x: &lt;b&gt;");
  });
  it("does not mutate the input", () => {
    const o = { f: "$mv:time" };
    hydrateOption(o);
    expect(o.f).toBe("$mv:time");
  });
});

describe("browser-safe modules", () => {
  const dir = join(dirname(fileURLToPath(import.meta.url)), "../src");
  it.each(["format.ts", "hydrate.ts", "payload.ts", "escape.ts"])(
    "%s uses no Node APIs and imports only browser-safe modules",
    (f) => {
      const src = readFileSync(join(dir, f), "utf8").replace(/\/\/.*$/gm, "");
      expect(src).not.toMatch(
        /node:|\brequire\s*\(|\bprocess\b|\bBuffer\b|__dirname|import\.meta\.url/,
      );
      const imports = [...src.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1] as string);
      for (const i of imports) {
        expect(i, `${f} imports ${i}`).toMatch(
          /^\.\/(escape|format)\.js$|^\.\/contracts\/render\.js$/,
        );
      }
    },
  );
});

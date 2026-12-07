import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { browserSafeProblems } from "../../../tests/support/browser-safe.js";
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
    b: [
      { formatter: "$mv:time" },
      { formatter: "$mv:time:day" },
      { valueFormatter: "$mv:value" },
      "plain",
      "$mv:bogus",
      "$mv:value:a:b",
      3,
      null,
    ],
    tip: { formatter: "$mv:tooltip:bytes" },
  }) as {
    a: { axisLabel: { formatter: Fn } };
    b: Array<Record<string, Fn> | string | number | null>;
    tip: { formatter: Fn };
  };

  it("swaps value, time and tooltip placeholders for functions and leaves other strings", () => {
    expect(h.a.axisLabel.formatter(0.0123)).toBe("12.3 ms");
    const b = h.b as Array<Record<string, Fn>>;
    expect(b[0]?.["formatter"]?.(Date.UTC(2026, 0, 2, 3, 4, 5))).toBe("2026-01-02 03:04:05");
    expect(b[1]?.["formatter"]?.(Date.UTC(2026, 0, 2))).toBe("2026-01-02");
    expect(b[2]?.["valueFormatter"]?.(1500)).toBe("1.5k");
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
  // C-Q03 (D-153): only strings under formatter keys are hydrated; everything else stays data.
  it("leaves placeholder-looking strings under any other key alone", () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    type Any = any;
    const o = hydrateOption({
      xAxis: { type: "category", data: ["$mv:time"] },
      legend: { data: ["$mv:value"] },
      title: { text: "$mv:tooltip" },
      axisLabel: { color: "$mv:time", formatter: "$mv:time" },
      series: [{ name: "$mv:value", label: { formatter: ["$mv:time"] } }],
    }) as Record<string, Any>;
    expect(o["xAxis"].data).toEqual(["$mv:time"]);
    expect(o["legend"].data).toEqual(["$mv:value"]);
    expect(o["title"].text).toBe("$mv:tooltip");
    expect(o["axisLabel"].color).toBe("$mv:time");
    expect(typeof o["axisLabel"].formatter).toBe("function");
    expect(o["series"][0].name).toBe("$mv:value");
    expect(o["series"][0].label.formatter).toEqual(["$mv:time"]);
  });
  it("does not mutate the input", () => {
    const o = { formatter: "$mv:time" };
    hydrateOption(o);
    expect(o.formatter).toBe("$mv:time");
  });
});

describe("browser-safe modules (§1.2)", () => {
  const src = join(dirname(fileURLToPath(import.meta.url)), "../src");
  const readReal = (p: string): string | undefined =>
    existsSync(p) ? readFileSync(p, "utf8") : undefined;

  it.each(["format.ts", "hydrate.ts", "payload.ts", "escape.ts"])(
    "%s, and everything it imports, uses no Node APIs",
    (f) => {
      expect(browserSafeProblems(f, src, readReal)).toEqual([]);
    },
  );

  // The checker itself: each fixture must be reported, so it cannot be bypassed by a different syntax.
  const check = (text: string, extra: Record<string, string> = {}): string[] => {
    const files: Record<string, string> = { "/v/a.ts": text, ...extra };
    return browserSafeProblems("a.ts", "/v", (p) => files[p]);
  };
  it.each([
    ["named import", 'import { existsSync, readFileSync } from "node:fs";'],
    ["bare fs", 'import fs from "fs";'],
    ["bare path", 'import * as p from "path";'],
    ["bare os", 'import os from "os";'],
    ["side-effect import", 'import "node:fs";'],
    ["side-effect import, bare", 'import "fs";'],
    ["dynamic import", 'const m = await import("node:fs");'],
    ["dynamic import, bare", 'const m = await import("os");'],
    ["non-literal dynamic import", "const m = await import(name);"],
    ["export from", 'export { x } from "node:fs";'],
    ["export star from", 'export * from "path";'],
    ["export star as", 'export * as p from "path";'],
    ["third-party package", 'import { x } from "left-pad";'],
    ["runtime import of themes", 'import { themes } from "@miraviz/themes";'],
    ["other miraviz package", 'import type { x } from "@miraviz/adapters";'],
    [
      "createRequire",
      'import { createRequire } from "module";\nconst r = createRequire(import.meta.url);',
    ],
    ["require call", 'const fs = require("fs");'],
    ["process", "const e = process.env.HOME;"],
    ["globalThis.process", "const e = globalThis.process.cwd();"],
    ["globalThis index", 'const e = globalThis["process"];'],
    ["Buffer", 'const b = Buffer.from("x");'],
    ["__dirname", "const d = __dirname;"],
    ["__filename", "const d = __filename;"],
    ["import.meta", "const u = import.meta.url;"],
    ["relative import outside the allowlist", 'import { x } from "./errors.js";'],
    ["relative import out of src", 'import { x } from "../../tests/x.js";'],
    ["comment before the import", '/* c */ import fs from "node:fs";'],
    ["a // inside a string does not hide code", 'const u = "http://x"; const p = process.env;'],
    ["string then import", 'const u = "http://x"; import("node:fs");'],
    ["template literal then use", "const s = `${process.env.A}`;"],
  ])("rejects: %s", (_name, text) => {
    expect(check(text).length, text).toBeGreaterThan(0);
  });

  it("follows allowed local imports transitively", () => {
    const files = {
      "/v/format.ts": 'import { y } from "./escape.js";\nexport const x = y;',
      "/v/escape.ts":
        'import { existsSync, readFileSync } from "node:fs";\nexport const y = readFileSync;',
    };
    const problems = check('import { x } from "./format.js";', files);
    expect(problems).toEqual(['escape.ts imports "node:fs"']);
    const files2 = {
      "/v/format.ts": 'import { y } from "./escape.js";\nexport const x = y;',
      "/v/escape.ts": "export const y = process.pid;",
    };
    expect(check('import { x } from "./format.js";', files2)).toEqual(["escape.ts uses process"]);
    // contracts/ is type-only territory but is followed too
    const files3 = { "/v/contracts/m.ts": 'import fs from "fs";\nexport type T = 1;' };
    expect(check('import type { T } from "./contracts/m.js";', files3)).toEqual([
      'contracts/m.ts imports "fs"',
    ]);
  });

  it("accepts the allowed shapes", () => {
    const files = {
      "/v/escape.ts": "export const e = 1;",
      "/v/contracts/render.ts":
        'import type { ThemeTokens } from "@miraviz/themes";\nexport type R = ThemeTokens;',
    };
    expect(
      check(
        '// uses process in a comment: process.env\nimport type { R } from "./contracts/render.js";\n' +
          'import { e } from "./escape.js";\nconst s = "process, Buffer, require(\'fs\')";\nexport const x = [e, s, 1 / 2, /process/];',
        files,
      ),
    ).toEqual([]);
  });

  it("is not confused by a cyclic import among allowed modules", () => {
    const files = {
      "/v/format.ts": 'import "./escape.js";',
      "/v/escape.ts": 'import "./format.js";',
    };
    expect(check('import "./format.js";', files)).toEqual([]);
  });

  it("reports a missing local file instead of passing it", () => {
    expect(check('import "./escape.js";')).toEqual(["escape.ts does not exist"]);
  });
});

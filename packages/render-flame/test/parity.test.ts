import { describe, expect, it } from "vitest";
import { formatNumber, formatValue } from "@miraviz/core";
import type { FlameWidgetData } from "@miraviz/core";
import { getTheme } from "@miraviz/themes";
import { FLAME_WIDGET_JS, buildFlameTree, flameWidgetData } from "../src/index.js";

interface El {
  className: string;
  textContent: string | null;
  children: El[];
  listeners: Record<string, Array<(e: unknown) => void>>;
  attrs: Record<string, string>;
}
function mkEl(): El {
  return { className: "", textContent: null, children: [], listeners: {}, attrs: {} };
}
function boot(d: FlameWidgetData): El {
  const make = (): El & Record<string, unknown> => {
    const e = mkEl() as El & Record<string, unknown>;
    e["clientWidth"] = 600;
    e["value"] = "";
    e["appendChild"] = (c: El): El => (e.children.push(c), c);
    e["removeChild"] = (c: El): void => {
      e.children = e.children.filter((x) => x !== c);
    };
    Object.defineProperty(e, "firstChild", { get: () => e.children[0] });
    e["setAttribute"] = (k: string, v: string): void => {
      e.attrs[k] = v;
    };
    e["getAttribute"] = (k: string): string | null => e.attrs[k] ?? null;
    e["addEventListener"] = (t: string, l: (x: unknown) => void): void => {
      (e.listeners[t] ??= []).push(l);
    };
    return e;
  };
  const win: { miravizWidgets?: Record<string, (...a: unknown[]) => void> } = {};
  const doc = { createElement: make, createElementNS: make };
  new Function("window", "document", FLAME_WIDGET_JS)(win, doc);
  const host = make();
  win.miravizWidgets?.["flame"]?.(host, { widget: d }, {}, getTheme("light"));
  return host;
}
const find = (e: El, cls: string): El | undefined =>
  e.className === cls ? e : e.children.map((c) => find(c, cls)).find((x) => x !== undefined);

const UNIT = { "cpu-ns": "nanoseconds", bytes: "bytes", count: "count" } as const;
const VALUES = [
  0,
  1,
  7,
  59.96,
  999.6,
  999.4,
  1000,
  1023.6,
  1024,
  1500,
  59_960_000_000,
  59.96e9,
  3599.6e9,
  1e12,
  123456789,
  0.5,
  999_500,
  999_999,
  1e15,
  1e21,
  86400e9 * 4000,
];
describe("widget formatting parity with core", () => {
  for (const unit of ["cpu-ns", "bytes", "count"] as const) {
    it(`formatValue parity for ${unit}`, () => {
      for (const v of VALUES) {
        const t = buildFlameTree({
          kind: "profile",
          unit,
          truncation: { truncated: false } as never,
          samples: [{ stack: [], value: v }],
        });
        const host = boot(flameWidgetData(t));
        const info = find(host, "mv-flame-info")?.textContent ?? "";
        const want = formatValue(v, UNIT[unit]);
        expect(info).toBe(`all · ${want} (${v > 0 ? 100 : 0}%) · self ${want}`);
      }
    });
  }
  it("percent parity with formatNumber(share, 1)", () => {
    for (const [a, b] of [
      [1, 2],
      [1, 3],
      [2, 3],
      [1, 7],
      [999, 1],
      [4, 996],
      [12345, 1],
    ] as const) {
      const t = buildFlameTree({
        kind: "profile",
        unit: "count",
        truncation: { truncated: false } as never,
        samples: [
          { stack: ["a"], value: a },
          { stack: ["b"], value: b },
        ],
      });
      const host = boot(flameWidgetData(t));
      const svg = find(host, "mv-flame-chart")?.children[0] as El;
      const rect = svg.children.find((c) => c.attrs["data-i"] === "1") as El;
      for (const l of svg.listeners["mouseover"] ?? []) l({ target: rect });
      const share = (a / (a + b)) * 100;
      expect(find(host, "mv-flame-info")?.textContent).toContain(`(${formatNumber(share, 1)}%)`);
    }
  });
});

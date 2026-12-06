import { describe, expect, it } from "vitest";
import type { FlameWidgetData } from "@miraviz/core";
import { getTheme } from "@miraviz/themes";
import { FLAME_WIDGET_JS, buildFlameTree, flameWidgetData } from "../src/index.js";

class FakeEl {
  children: FakeEl[] = [];
  attrs: Record<string, string> = {};
  listeners: Record<string, Array<(e: unknown) => void>> = {};
  className = "";
  textContent: string | null = null;
  value = "";
  clientWidth = 600;
  constructor(public tag: string) {}
  get firstChild(): FakeEl | undefined {
    return this.children[0];
  }
  appendChild(c: FakeEl): FakeEl {
    this.children.push(c);
    return c;
  }
  removeChild(c: FakeEl): void {
    this.children = this.children.filter((x) => x !== c);
  }
  setAttribute(n: string, v: string): void {
    this.attrs[n] = v;
  }
  getAttribute(n: string): string | null {
    return this.attrs[n] ?? null;
  }
  addEventListener(t: string, l: (e: unknown) => void): void {
    (this.listeners[t] ??= []).push(l);
  }
  fire(t: string, target: FakeEl = this): void {
    for (const l of this.listeners[t] ?? []) l({ target });
  }
  all(): FakeEl[] {
    return [this, ...this.children.flatMap((c) => c.all())];
  }
}

function run(d: FlameWidgetData): { host: FakeEl; created: FakeEl[] } {
  const created: FakeEl[] = [];
  const mk = (tag: string): FakeEl => {
    const e = new FakeEl(tag);
    created.push(e);
    return e;
  };
  const win: { miravizWidgets?: Record<string, (...a: unknown[]) => void> } = {};
  const doc = { createElement: mk, createElementNS: (_ns: string, t: string) => mk(t) };
  new Function("window", "document", FLAME_WIDGET_JS)(win, doc);
  const host = new FakeEl("div");
  win.miravizWidgets?.["flame"]?.(host, { widget: d }, {}, getTheme("light"));
  return { host, created };
}
const rects = (host: FakeEl): FakeEl[] => host.all().filter((e) => e.tag === "rect");
const HOSTILE = "<img src=x onerror=alert(1)></script>&amp;\u2028\"'";

const data = flameWidgetData(
  buildFlameTree({
    kind: "profile",
    unit: "cpu-ns",
    truncation: { truncated: false } as never,
    samples: [
      { stack: ["a", "b"], value: 600 },
      { stack: ["a", "c"], value: 300 },
      { stack: [HOSTILE], value: 100 },
    ],
  }),
);

describe("flame widget", () => {
  it("registers and draws one rect per frame", () => {
    const { host } = run(data);
    expect(rects(host)).toHaveLength(5);
    expect(rects(host)[0]?.attrs["width"]).toBe("600");
  });
  it("click zooms a frame to the full width, and the root resets", () => {
    const { host } = run(data);
    const svg = host.all().find((e) => e.tag === "svg") as FakeEl;
    const a = rects(host)[2] as FakeEl; // "a" = 90% (the hostile name sorts first)
    expect(a.attrs["width"]).toBe("540");
    svg.fire("click", a);
    const after = rects(host);
    const zoomed = after.find((r) => r.attrs["data-i"] === "2") as FakeEl;
    const b = after.find((r) => r.attrs["data-i"] === "3") as FakeEl;
    expect(zoomed.attrs["width"]).toBe("600");
    expect(Number(b.attrs["width"])).toBeCloseTo(400);
    const svg2 = host.all().find((e) => e.tag === "svg") as FakeEl;
    svg2.fire("click", after.find((r) => r.attrs["data-i"] === "0") as FakeEl);
    expect(rects(host)[2]?.attrs["width"]).toBe("540");
  });
  it("search highlights matches case-insensitively and shows their share", () => {
    const { host } = run(data);
    const box = host.all().find((e) => e.tag === "input") as FakeEl;
    box.value = "B";
    box.fire("input");
    const hit = rects(host).filter((r) => r.attrs["stroke-width"] === "2");
    expect(hit).toHaveLength(1);
    const sum = host.all().find((e) => e.className === "mv-flame-sum") as FakeEl;
    expect(sum.textContent).toBe("1 match \u00b7 60% of total");
  });
  it("hover shows details; hostile names are only ever textContent", () => {
    const { host, created } = run(data);
    const svg = host.all().find((e) => e.tag === "svg") as FakeEl;
    const hostile = rects(host).find((r) => r.attrs["data-i"] === "1") as FakeEl;
    svg.fire("mouseover", hostile);
    const info = host.all().find((e) => e.className === "mv-flame-info") as FakeEl;
    expect(info.textContent).toContain(HOSTILE);
    expect(info.textContent).toContain("100 ns");
    for (const e of created) {
      for (const [k, v] of Object.entries(e.attrs)) {
        expect(k).toMatch(/^[a-zA-Z-]+$/);
        expect(k.startsWith("on")).toBe(false);
        expect(v).not.toContain("<img");
      }
      expect(e.tag).toMatch(/^(div|span|input|svg|rect|text)$/);
    }
    const texts = created.filter((e) => e.tag === "text").map((e) => e.textContent);
    expect(texts.some((t) => t?.startsWith("<img") === true)).toBe(true); // literal text, never markup
  });
  it("draws nothing for a missing payload", () => {
    const win: { miravizWidgets?: Record<string, (...a: unknown[]) => void> } = {};
    new Function("window", "document", FLAME_WIDGET_JS)(win, {});
    const host = new FakeEl("div");
    win.miravizWidgets?.["flame"]?.(host, {}, {}, getTheme("light"));
    expect(host.children).toHaveLength(0);
  });
});

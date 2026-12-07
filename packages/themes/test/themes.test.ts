import { describe, expect, it } from "vitest";
import { getTheme, themeCss, themes } from "../src/index.js";

function keyPaths(v: unknown, prefix = ""): string[] {
  if (v === null || typeof v !== "object") return [prefix];
  if (Array.isArray(v)) return [`${prefix}[${v.length}]`];
  return Object.keys(v)
    .sort()
    .flatMap((k) => keyPaths((v as Record<string, unknown>)[k], `${prefix}.${k}`));
}

describe("themes", () => {
  it("light and dark have identical key sets", () => {
    expect(keyPaths(themes.light)).toEqual(keyPaths(themes.dark));
  });

  it("has the documented array sizes and lowercase #rrggbb colours", () => {
    for (const t of Object.values(themes)) {
      expect(t.palette).toHaveLength(10);
      expect(t.sequential).toHaveLength(9);
      expect(t.flame).toHaveLength(8);
      const colours = [
        ...Object.values(t.color),
        ...t.palette,
        ...t.sequential,
        ...t.flame,
        ...Object.values(t.diverging),
        ...Object.values(t.levels),
      ];
      for (const c of colours) expect(c).toMatch(/^#[0-9a-f]{6}$/);
      expect(t.size.pageWidth).toBe(1200);
      expect(t.size.panelHeight).toBe(320);
      expect(t.size.statHeight).toBe(140);
      expect(t.size.tableRowHeight).toBe(22);
      expect(t.size.flameRowHeight).toBe(18);
      expect(t.size.waterfallRowHeight).toBe(20);
    }
  });

  it("getTheme returns the token set by name", () => {
    expect(getTheme("dark").name).toBe("dark");
    expect(getTheme("light")).toBe(themes.light);
  });

  it("themeCss emits sorted --mv-* variables and indexed arrays", () => {
    const css = themeCss(themes.light);
    expect(css.startsWith(":root{")).toBe(true);
    expect(css.endsWith("}")).toBe(true);
    expect(css).toContain("--mv-palette-0:#2563eb;");
    expect(css).toContain("--mv-palette-9:#ca8a04;");
    expect(css).toContain("--mv-color-textMuted:#59636e;");
    expect(css).toContain("--mv-size-pageWidth:1200px;");
    const names = [...css.matchAll(/--mv-([A-Za-z0-9-]+):/g)].map((m) => m[1] as string);
    const groups = names.map((n) => n.split("-")[0] as string);
    expect(groups).toEqual([...groups].sort());
    expect(themeCss(themes.light)).toBe(css);
  });

  // C2-Q09: token values are interpolated into a <style> element and CSS declarations.
  it("every token value is CSS-safe and an unsafe value is refused", () => {
    const strings: string[] = [];
    const walk = (v: unknown): void => {
      if (typeof v === "string") strings.push(v);
      else if (Array.isArray(v)) v.forEach(walk);
      else if (v !== null && typeof v === "object") Object.values(v).forEach(walk);
    };
    for (const t of Object.values(themes)) walk(t);
    expect(strings.length).toBeGreaterThan(20);
    for (const s of strings) expect(s, s).toMatch(/^[^<>{};\\]*$/);
    for (const bad of ["red;}</style><script>", "a{b", "x\\72 y", "<b>"]) {
      const t = { ...themes.light, color: { ...themes.light.color, text: bad } };
      expect(() => themeCss(t as typeof themes.light), bad).toThrow(RangeError);
    }
  });
});

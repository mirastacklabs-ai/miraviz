import { describe, expect, it } from "vitest";
import { themes } from "@miraviz/themes";
import { mountSnapshot } from "../src/browser/snapshot.js";
import { BASE_CSS } from "../src/css.js";
import { renderPage } from "../src/index.js";
import { FakeDoc, fakeEcharts, fakeWin } from "./fake-dom.js";
import { MIXED, config, echartsPanel, input, pageData } from "./fixtures.js";

// M7b: layouts (columns 1..4) and the dark theme in the HTML page.
const many = (n: number) => Array.from({ length: n }, (_, i) => echartsPanel(`p${i}`, i % 3 !== 2));

describe("page layout (CSS grid)", () => {
  for (const columns of [1, 2, 3, 4] as const) {
    it(`${columns} column(s): grid variable, panels in spec order, up to 12 panels`, () => {
      const panels = many(12);
      const html = renderPage(input("snapshot", "light", panels, { columns }));
      expect(html).toContain(`<main class="mv-grid" style="--mv-columns:${columns}">`);
      const ids = [...html.matchAll(/<section class="mv-panel" id="mv-panel-(p\d+)"/g)].map(
        (m) => m[1],
      );
      expect(ids).toEqual(panels.map((p) => p.id));
    });
  }

  it("a single panel renders in a one-panel grid", () => {
    const html = renderPage(input("snapshot", "light", many(1), { columns: 4 }));
    expect(html.match(/<section class="mv-panel"/g)).toHaveLength(1);
  });

  it("the grid uses equal, shrinkable tracks and the panels stretch to the row height", () => {
    expect(BASE_CSS).toContain(
      ".mv-grid{display:grid;grid-template-columns:repeat(var(--mv-columns,1),minmax(0,1fr));gap:var(--mv-space-gap)}",
    );
    expect(BASE_CSS).toMatch(/\.mv-panel\{[^}]*min-width:0/);
    // default stretch (no align-items on the grid or panel rules; other flex rows may set it)
    expect(BASE_CSS.match(/\.mv-grid\{[^}]*\}/g)?.join("")).not.toContain("align-items");
    expect(BASE_CSS.match(/\.mv-panel\{[^}]*\}/g)?.join("")).not.toContain("align-items"); // default stretch: a row is as tall as its tallest panel
  });

  it("collapses to fewer columns on narrow viewports (3-4 -> 2 at <= 900px, any -> 1 at <= 560px)", () => {
    expect(BASE_CSS).toContain(
      "@media (max-width:900px){.mv-grid{grid-template-columns:repeat(min(var(--mv-columns,1),2),minmax(0,1fr))}}",
    );
    expect(BASE_CSS).toContain(
      "@media (max-width:560px){.mv-grid{grid-template-columns:minmax(0,1fr)}}",
    );
    // the media rules come after the base rule so they win at equal specificity
    expect(BASE_CSS.indexOf("@media (max-width:900px)")).toBeGreaterThan(
      BASE_CSS.indexOf(".mv-grid{display:grid"),
    );
    expect(BASE_CSS.indexOf("@media (max-width:560px)")).toBeGreaterThan(
      BASE_CSS.indexOf("@media (max-width:900px)"),
    );
  });

  it("the stylesheet takes every colour from the theme variables (no literal colours)", () => {
    expect(BASE_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
  });
});

describe("dark theme page", () => {
  const html = renderPage(input("snapshot", "dark", MIXED));
  const t = themes.dark;

  it("selects the dark tokens in the page, the config and the :root variables", () => {
    expect(html).toContain('<html lang="en" data-theme="dark">');
    expect(html).toContain(`--mv-color-background:${t.color.background};`);
    expect(html).toContain(`--mv-color-text:${t.color.text};`);
    expect(html).toContain(`--mv-palette-9:${t.palette[9]};`);
    expect(html).not.toContain(`--mv-color-background:${themes.light.color.background};`);
    expect(html).toContain('"theme":"dark"');
    expect(html).toContain(`"background":"${t.color.background}"`);
  });

  it("live pages carry the dark tokens and chrome too", () => {
    const live = renderPage(input("live", "dark", MIXED));
    expect(live).toContain('data-theme="dark"');
    expect(live).toContain(`--mv-color-surface:${t.color.surface};`);
  });
});

describe("synced cursor + zoom in every layout", () => {
  for (const columns of [1, 2, 3, 4] as const) {
    for (const theme of ["light", "dark"] as const) {
      it(`${columns} column(s), ${theme}: time panels share the mv-time group and are connected`, () => {
        const panels = many(6); // p2 and p5 have no time axis
        const cfg = config(panels, theme, "snapshot", { columns });
        const doc = new FakeDoc();
        doc.json("miraviz-config", cfg);
        doc.json("miraviz-data", pageData(panels));
        for (const p of panels) doc.panel(p.id);
        const { api, calls } = fakeEcharts();
        const { win } = fakeWin("", api);
        mountSnapshot(doc, win);
        expect(calls.init.map((c) => c.chart.group)).toEqual([
          "mv-time",
          "mv-time",
          "",
          "mv-time",
          "mv-time",
          "",
        ]);
        expect(new Set(calls.connect)).toEqual(new Set(["mv-time"]));
      });
    }
  }
});

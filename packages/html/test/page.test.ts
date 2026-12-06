import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CSP_LIVE, CSP_SNAPSHOT } from "@miraviz/core";
import { ECHARTS_BUNDLE_JS } from "@miraviz/render-echarts";
import { expectGolden } from "../../../tests/support/golden.js";
import { cspFor, logTableData, renderPage, renderTableSvg } from "../src/index.js";
import { assertInlineSafe } from "../src/page.js";
import { WIDGET_SCRIPTS } from "../src/widgets.js";
import {
  LIVE_BOOTSTRAP_JS,
  SNAPSHOT_BOOTSTRAP_JS,
} from "../src/generated/browser-scripts.generated.js";
import {
  GENERATED_PATH,
  buildBrowserScripts,
  generatedSource,
  assertInlineSafe as buildAssert,
} from "../scripts/browser.mjs";
import { HOSTILE, MIXED, echartsPanel, input, widgetPanel } from "./fixtures.js";

const here = dirname(fileURLToPath(import.meta.url));
const BUNDLE_MARK = "/*ECHARTS_BUNDLE*/";

/** Goldens keep the 700 KB ECharts bundle out: it has its own byte tests. */
function forGolden(html: string): string {
  expect(html).toContain(`<script>${ECHARTS_BUNDLE_JS}</script>`);
  return html.replace(ECHARTS_BUNDLE_JS, BUNDLE_MARK);
}

describe("cspFor (§5.8)", () => {
  it("returns the exact strings", () => {
    expect(cspFor("snapshot")).toBe(
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'",
    );
    expect(cspFor("live")).toBe(
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'",
    );
    expect(cspFor("snapshot")).toBe(CSP_SNAPSHOT);
    expect(cspFor("live")).toBe(CSP_LIVE);
  });

  it("is the content of the CSP meta tag, written unescaped", () => {
    for (const mode of ["snapshot", "live"] as const) {
      const html = renderPage(input(mode, "light", MIXED));
      expect(html).toContain(
        `<meta http-equiv="Content-Security-Policy" content="${cspFor(mode)}">`,
      );
    }
  });
});

describe("renderPage goldens", () => {
  for (const mode of ["snapshot", "live"] as const) {
    for (const theme of ["light", "dark"] as const) {
      it(`${mode} ${theme} with echarts panels`, () => {
        expectGolden(
          `html/${mode}-${theme}-echarts.html`,
          forGolden(renderPage(input(mode, theme, MIXED))),
        );
      });
    }
  }
  it("snapshot light without echarts panels (no bundle)", () => {
    const html = renderPage(
      input("snapshot", "light", [widgetPanel("f", "flame"), widgetPanel("t", "table")]),
    );
    expect(html).not.toContain("var echarts=");
    expectGolden("html/snapshot-light-widgets.html", html);
  });
  it("live dark without echarts panels", () => {
    const html = renderPage(input("live", "dark", [widgetPanel("w", "waterfall")]));
    expect(html).not.toContain("var echarts=");
    expectGolden("html/live-dark-widgets.html", html);
  });
});

describe("renderPage structure (§5.8)", () => {
  const html = renderPage(input("snapshot", "light", MIXED));

  it("follows the skeleton order with no comments", () => {
    const marks = [
      '<!DOCTYPE html><html lang="en" data-theme="light"><head>',
      '<meta charset="utf-8"><meta http-equiv="Content-Security-Policy"',
      '<meta name="viewport" content="width=device-width,initial-scale=1">',
      '<meta name="generator" content="miraviz 0.0.0-test">',
      "<title>Checkout latency</title><style>:root{",
      '<header class="mv-header"><h1>Checkout latency</h1><p class="mv-ask">Why is checkout slow?</p>',
      '<p class="mv-meta">metrics.json, prod (prometheus) · 2026-01-01 00:00:00 – 2026-01-01 01:00:00 UTC</p></header>',
      '<main class="mv-grid" style="--mv-columns:2">',
      '<section class="mv-panel" id="mv-panel-cpu" data-widget="echarts"><h2>Panel cpu</h2>',
      '<p class="mv-rationale" title="why cpu">why cpu</p><div class="mv-body"></div></section>',
      "</main><script>var echarts=",
      '<script type="application/json" id="miraviz-data">',
      '<script type="application/json" id="miraviz-config">',
      "</script></body></html>",
    ];
    let at = -1;
    for (const m of marks) {
      const i = html.indexOf(m, at + 1);
      expect(i, m).toBeGreaterThan(at);
      at = i;
    }
    expect(html).not.toContain("<!--");
    expect(html.indexOf("miraviz-data")).toBeLessThan(html.indexOf("miraviz-config"));
  });

  it("has no live controls in a snapshot, and a controls container in live mode", () => {
    expect(html).not.toContain('id="mv-controls"');
    expect(renderPage(input("live", "light", MIXED))).toContain(
      '<div class="mv-controls" id="mv-controls"></div></header>',
    );
  });

  it("inlines the ECharts bundle only when an echarts panel exists (D-14)", () => {
    expect(html).toContain(ECHARTS_BUNDLE_JS);
    const none = renderPage(input("snapshot", "light", [widgetPanel("f", "flame")]));
    expect(none).not.toContain(ECHARTS_BUNDLE_JS);
    expect(none.length).toBeLessThan(60_000);
  });

  it("inlines only the widget scripts in use, in a fixed order, and none when none is used", () => {
    const only = (ps: Parameters<typeof input>[2]) => renderPage(input("snapshot", "light", ps));
    expect(only(MIXED)).not.toMatch(/miravizWidgets\./);
    const flameOnly = only([widgetPanel("f", "flame")]);
    expect(flameOnly).toContain("miravizWidgets.flame=");
    expect(flameOnly).not.toContain("miravizWidgets.table=");
    const all = only([
      widgetPanel("w", "waterfall"),
      widgetPanel("f", "flame"),
      widgetPanel("t", "table"),
    ]);
    const order = ["table", "flame", "waterfall"].map((w) => all.indexOf(`miravizWidgets.${w}=`));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order.every((i) => i > 0)).toBe(true);
  });

  it("uses the snapshot or live bootstrap as the last script", () => {
    expect(html.endsWith(`<script>${SNAPSHOT_BOOTSTRAP_JS}</script></body></html>`)).toBe(true);
    const live = renderPage(input("live", "light", MIXED));
    expect(live.endsWith(`<script>${LIVE_BOOTSTRAP_JS}</script></body></html>`)).toBe(true);
  });

  it("is byte-identical across renders", () => {
    const a = renderPage(input("snapshot", "dark", MIXED));
    const b = renderPage(input("snapshot", "dark", MIXED));
    expect(a).toBe(b);
  });

  it("stays within the size budget (plan §10.1: ≤ 3 MB typical)", () => {
    expect(Buffer.byteLength(ECHARTS_BUNDLE_JS)).toBeLessThan(1_000_000);
    expect(Buffer.byteLength(html)).toBeLessThan(1_000_000);
  });
});

function blocks(html: string): { data: string; config: string } {
  const get = (id: string): string => {
    const m = new RegExp(`<script type="application/json" id="${id}">(.*?)</script>`, "s").exec(
      html,
    );
    return m?.[1] ?? "";
  };
  return { data: get("miraviz-data"), config: get("miraviz-config") };
}

describe("JSON blocks", () => {
  it("replace < > & U+2028 U+2029 with JSON unicode escapes and round-trip", () => {
    const p = echartsPanel("a", true, `x<y>z&w\u2028\u2029`);
    const inp = input("snapshot", "light", [p]);
    const html = renderPage(inp);
    const { data, config } = blocks(html);
    for (const b of [data, config]) {
      expect(b).not.toMatch(/[<>&\u2028\u2029]/);
    }
    expect(config).toContain("x\\u003cy\\u003ez\\u0026w\\u2028\\u2029");
    expect(JSON.parse(config)).toEqual(JSON.parse(JSON.stringify(inp.config)));
    expect(JSON.parse(data)).toEqual(JSON.parse(JSON.stringify(inp.data)));
  });

  it("are canonical JSON (sorted keys, no whitespace)", () => {
    const { config } = blocks(renderPage(input("snapshot", "light", MIXED)));
    expect(config.startsWith('{"ask":"Why is checkout slow?","columns":2,')).toBe(true);
    expect(config).not.toMatch(/\n| {2}/);
  });
});

function stripScripts(html: string): string {
  return html
    .replace(/<script[^>]*>[\s\S]*?<\/script>/g, "<script></script>")
    .replace(/<style>[\s\S]*?<\/style>/, "<style></style>");
}

/** Tag names that appear outside script and style elements. */
function tagNames(html: string): string[] {
  const stripped = stripScripts(html);
  return [...stripped.matchAll(/<([a-zA-Z][a-zA-Z0-9]*)/g)].map((m) => m[1] as string);
}

describe("hostile labels (§5.8)", () => {
  const ESCAPED = "&lt;img src=x onerror=alert(1)&gt;&lt;/script&gt;&amp;amp;\u2028&quot;&#39;";
  for (const mode of ["snapshot", "live"] as const) {
    it(`${mode}: title, ask, sources, range, rationale, panel titles and ids are text only`, () => {
      const p = { ...echartsPanel(`i${HOSTILE}d`, true, HOSTILE), rationale: HOSTILE };
      const inp = input(mode, "light", [p], {
        title: HOSTILE,
        ask: HOSTILE,
        header: {
          sources: [HOSTILE, HOSTILE],
          range: null,
          rangeText: HOSTILE,
        },
      });
      const html = renderPage({ ...inp, version: HOSTILE });
      expect(html).toContain(`<h1>${ESCAPED}</h1>`);
      expect(html).toContain(`<p class="mv-ask">${ESCAPED}</p>`);
      expect(html).toContain(`<title>${ESCAPED}</title>`);
      expect(html).toContain(`<h2>${ESCAPED}</h2>`);
      expect(html).toContain(`title="${ESCAPED}">${ESCAPED}</p>`);
      expect(html).toContain(`content="miraviz ${ESCAPED}"`);
      expect(html).toContain(`<p class="mv-meta">${ESCAPED}, ${ESCAPED} · ${ESCAPED}</p>`);
      expect(html).toContain(`id="mv-panel-i${ESCAPED}d"`);
      // no element injected
      const expected = new Set([
        "html",
        "head",
        "meta",
        "title",
        "style",
        "body",
        "header",
        "h1",
        "p",
        "div",
        "main",
        "section",
        "h2",
        "script",
      ]);
      const seen = tagNames(html);
      expect(seen.filter((t) => !expected.has(t))).toEqual([]);
      expect(stripScripts(html)).not.toContain("<img");
      // every <script> element is closed exactly once: the hostile `</script>` never appears raw
      expect(html.match(/<script/g)?.length).toBe(html.match(/<\/script>/g)?.length);
      // JSON blocks keep the hostile text literally (after parsing)
      const cfg = JSON.parse(blocks(html).config) as { title: string };
      expect(cfg.title).toBe(HOSTILE);
    });
  }
});

describe("inline script check (build time)", () => {
  it("accepts every inlined script of this package", () => {
    for (const [n, s] of [
      ["bundle", ECHARTS_BUNDLE_JS],
      ["snapshot", SNAPSHOT_BOOTSTRAP_JS],
      ["live", LIVE_BOOTSTRAP_JS],
      ...WIDGET_SCRIPTS.map(([w, js]) => [`${w} widget`, js] as const),
    ] as const) {
      expect(() => assertInlineSafe(n, s), n).not.toThrow();
      expect(() => buildAssert(n, s), n).not.toThrow();
    }
  });
  it("rejects </script and <!-- in any case, at render time and in the build script", () => {
    for (const bad of ["a</script>b", "a</SCRIPT >b", "x<!--y", "x</ScRiPt"]) {
      expect(() => assertInlineSafe("t", bad)).toThrow(/E_INTERNAL|inlined script/);
      expect(() => buildAssert("t", bad)).toThrow(/inlined script/);
    }
  });
  it("the generated bootstraps match a fresh build (run `pnpm build:browser` after editing src/browser)", async () => {
    const fresh = await buildBrowserScripts();
    expect(fresh.snapshot).toBe(SNAPSHOT_BOOTSTRAP_JS);
    expect(fresh.live).toBe(LIVE_BOOTSTRAP_JS);
    expect(readFileSync(GENERATED_PATH, "utf8")).toBe(generatedSource(fresh));
    const again = await buildBrowserScripts();
    expect(again).toEqual(fresh);
  });
});

describe("DOM safety and network rules for inlined scripts", () => {
  const BANNED_DOM = /innerHTML|outerHTML|insertAdjacentHTML|document\.write/;
  const sources = readdirSync(join(here, "..", "src", "browser")).map((f) =>
    readFileSync(join(here, "..", "src", "browser", f), "utf8"),
  );
  const scripts: Array<[string, string]> = [
    ["snapshot bootstrap", SNAPSHOT_BOOTSTRAP_JS],
    ["live bootstrap", LIVE_BOOTSTRAP_JS],
    ...WIDGET_SCRIPTS.map(([w, js]): [string, string] => [`${w} widget`, js]),
    ...sources.map((s, i): [string, string] => [`src/browser file ${i}`, s]),
  ];
  it.each(scripts)("%s: no innerHTML, outerHTML, insertAdjacentHTML or document.write", (_n, s) => {
    expect(s).not.toMatch(BANNED_DOM);
  });
  it("the snapshot bootstrap makes no network request", () => {
    expect(SNAPSHOT_BOOTSTRAP_JS).not.toMatch(
      /fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|https?:/,
    );
    expect(readFileSync(join(here, "..", "src", "browser", "snapshot.ts"), "utf8")).not.toMatch(
      /fetch|XMLHttpRequest|WebSocket|EventSource/,
    );
  });
  it("the live bootstrap only calls /api/ on its own origin, and sets no on*, href or src attribute", () => {
    expect(LIVE_BOOTSTRAP_JS).not.toMatch(
      /https?:|XMLHttpRequest|WebSocket|EventSource|sendBeacon/,
    );
    expect(LIVE_BOOTSTRAP_JS).toContain("/api/panels/");
    for (const s of [LIVE_BOOTSTRAP_JS, SNAPSHOT_BOOTSTRAP_JS]) {
      expect(s).not.toMatch(/setAttribute\(["'`](on|href|src)/);
    }
  });
});

describe("renderPage input validation", () => {
  const P = [echartsPanel("a", false)];
  it.each([0, 5, 1.5, -1, Number.NaN, "2"])("rejects columns=%s with E_INTERNAL", (c) => {
    const i = input("snapshot", "light", P, { columns: c as never });
    expect(() => renderPage(i)).toThrow(/E_INTERNAL|columns/);
  });
  it.each([1, 2, 3, 4])("accepts columns=%s", (c) => {
    expect(renderPage(input("snapshot", "light", P, { columns: c as 1 | 2 | 3 | 4 }))).toContain(
      `--mv-columns:${c}`,
    );
  });
  it("rejects a mode mismatch and a live page that carries data", () => {
    const snap = input("snapshot", "light", P);
    expect(() => renderPage({ ...snap, mode: "live" })).toThrow(/mode/);
    const live = input("live", "light", P);
    expect(() => renderPage({ ...live, mode: "snapshot" })).toThrow(/mode/);
    expect(() =>
      renderPage({ ...live, data: { v: 1, panels: { a: snap.data.panels["a"]! } } }),
    ).toThrow(/live page .*data/);
  });
});

describe("table stubs (LG3)", () => {
  it("throw E_INTERNAL not implemented", () => {
    expect(() =>
      renderTableSvg(
        { columns: [], rows: [], totalRows: 0, truncated: false },
        undefined as never,
        100,
      ),
    ).toThrow(/not implemented/);
    expect(() =>
      logTableData({ kind: "log", entries: [], truncation: {} as never }, { messageMax: 1 }),
    ).toThrow(/not implemented/);
  });
});

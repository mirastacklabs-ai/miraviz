// C1 / plan §15 Browser: Playwright loads every gallery page (`pnpm gallery` -> gallery/<name>.html) and asserts no console
// errors (page errors and CSP violations included), no network requests, every panel rendered, and that zoom is synced
// across the time-axis panels of a multi-panel page.
import { expect, test } from "@playwright/test";
import { existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { watch } from "./watch.js";

const GALLERY = resolve("gallery");
const EXAMPLES = resolve("examples");
const STRICT_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

const pages = existsSync(GALLERY)
  ? readdirSync(GALLERY)
      .filter((f) => f.endsWith(".html"))
      .sort()
  : [];

test("the gallery has one page per example, at least 10 (M7)", () => {
  const examples = readdirSync(EXAMPLES, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => `${d.name}.html`)
    .sort();
  expect(examples.length).toBeGreaterThanOrEqual(10);
  expect(pages).toEqual(examples);
});

// Pages with at least two time-axis panels: their zoom check must never be skipped (Q02).
// prometheus-latency has a line panel and a heatmap over the same range (D-167).
const MULTI_TIME = new Set([
  "service-health.html",
  "dark-dashboard.html",
  "prometheus-latency.html",
]);

for (const file of pages) {
  test(`${file}: no console errors, no network, panels render`, async ({ page }) => {
    const w = await watch(page);
    const url = pathToFileURL(resolve(GALLERY, file)).href;
    await page.goto(url);
    // Every panel mounted: the bootstrap replaced the empty body with a chart canvas, a table, an svg or notice text.
    const sections = page.locator("section.mv-panel");
    const n = await sections.count();
    expect(n).toBeGreaterThan(0);
    await expect(page.locator("section.mv-panel .mv-body > *").first()).toBeAttached();
    for (let i = 0; i < n; i++) {
      const body = sections.nth(i).locator(".mv-body");
      expect(await body.evaluate((el) => el.childElementCount), `panel ${i} body`).toBeGreaterThan(
        0,
      );
    }
    await expect(page.locator(".mv-error")).toHaveCount(0);
    expect(
      await page.locator("meta[http-equiv='Content-Security-Policy']").getAttribute("content"),
    ).toBe(STRICT_CSP);
    await page.waitForLoadState("networkidle");
    expect(w.errors).toEqual([]);
    expect(await w.csp()).toEqual([]);
    // The document itself is the only request the page makes.
    expect(w.requests.map((r) => r.url)).toEqual([url]);
  });

  test(`${file}: zoom is synced across time panels`, async ({ page }) => {
    await page.goto(pathToFileURL(resolve(GALLERY, file)).href);
    await expect(page.locator("section.mv-panel .mv-body > *").first()).toBeAttached();
    const groups = await page.evaluate(() => {
      const w = window as unknown as {
        echarts?: { getInstanceByDom(el: Element): { group: string } | undefined };
      };
      const out: string[] = [];
      document.querySelectorAll("section.mv-panel .mv-body").forEach((el, i) => {
        const c = w.echarts?.getInstanceByDom(el);
        if (c !== undefined && c.group === "mv-time") out.push(String(i));
      });
      return out.map(Number);
    });
    const expected = MULTI_TIME.has(file);
    test.skip(!expected, "fewer than two time-axis panels");
    expect(await page.evaluate(() => "echarts" in window), "window.echarts present").toBe(true);
    expect(groups.length, "synced time panels").toBeGreaterThanOrEqual(2);
    const bodies = page.locator("section.mv-panel .mv-body");
    const zoomOf = (i: number) =>
      bodies.nth(i).evaluate((el) => {
        const w = window as unknown as {
          echarts: {
            getInstanceByDom(e: Element): {
              getOption(): { dataZoom: Array<{ start: number; end: number }> };
            };
          };
        };
        const z = w.echarts.getInstanceByDom(el).getOption().dataZoom[0];
        return z === undefined ? null : { start: z.start, end: z.end };
      });
    // The x window of a panel in epoch ms: time axes report ms, a heatmap reports column indices that map through
    // its `xAxis.mvTimes` (D-169). Compared in ms, because percent hides a different time span.
    const windowMs = (i: number) =>
      bodies.nth(i).evaluate((el) => {
        const w = window as unknown as {
          echarts: {
            getInstanceByDom(e: Element): {
              getOption(): {
                xAxis: Array<{ mvTimes?: number[] }>;
                dataZoom: Array<{ startValue: number; endValue: number }>;
              };
            };
          };
        };
        const o = w.echarts.getInstanceByDom(el).getOption();
        const z = o.dataZoom[0] as { startValue: number; endValue: number };
        const t = o.xAxis[0]?.mvTimes;
        if (t === undefined) return [z.startValue, z.endValue, 1]; // tolerance: 1 ms between lines
        const at = (x: number) => {
          const c = Math.min(Math.max(x, 0), t.length - 1);
          const lo = Math.floor(c);
          const hi = Math.min(lo + 1, t.length - 1);
          return (t[lo] as number) + ((t[hi] as number) - (t[lo] as number)) * (c - lo);
        };
        // tolerance: half a column step (the heatmap cannot show a partial column)
        return [at(z.startValue), at(z.endValue), ((t[1] ?? 0) - (t[0] ?? 0)) / 2];
      });
    const isHeatmap = (i: number) =>
      bodies.nth(i).evaluate((el) => {
        const w = window as unknown as {
          echarts: {
            getInstanceByDom(e: Element): { getOption(): { xAxis: Array<{ mvTimes?: unknown }> } };
          };
        };
        return w.echarts.getInstanceByDom(el).getOption().xAxis[0]?.mvTimes !== undefined;
      });
    const heatIdx: number[] = [];
    for (const g of groups) if (await isHeatmap(g)) heatIdx.push(g);
    if (file === "prometheus-latency.html")
      expect(heatIdx.length, "heatmap in the sync group").toBe(1);
    const fullWidth = new Map<number, number>();
    for (const h of heatIdx) {
      const f = await windowMs(h);
      fullWidth.set(h, (f[1] as number) - (f[0] as number));
    }
    // Zoom a line panel, then each heatmap, with the mouse wheel as a user would; every panel must follow in ms.
    for (const first of [groups[0] as number, ...heatIdx]) {
      for (const g of groups) {
        await bodies.nth(g).evaluate((el) => {
          const w = window as unknown as {
            echarts: { getInstanceByDom(e: Element): { dispatchAction(a: object): void } };
          };
          w.echarts
            .getInstanceByDom(el)
            .dispatchAction({ type: "dataZoom", dataZoomIndex: 0, start: 0, end: 100 });
        });
      }
      const before = await zoomOf(first);
      expect(before).toEqual({ start: 0, end: 100 });
      const box = await bodies.nth(first).boundingBox();
      expect(box).not.toBeNull();
      await page.mouse.move(
        (box?.x ?? 0) + (box?.width ?? 0) / 2,
        (box?.y ?? 0) + (box?.height ?? 0) / 2,
      );
      await page.mouse.wheel(0, -600);
      await expect.poll(async () => (await zoomOf(first))?.end ?? 100).toBeLessThan(100);
      const w0 = await windowMs(first);
      expect(w0[1]! - w0[0]!, "a real window").toBeGreaterThan(0);
      const z0 = await zoomOf(first);
      for (const g of groups) {
        if (g === first) continue;
        if (heatIdx.length > 0) {
          // The panels share one range here, so the synced windows must match in ms (percent alone would hide a
          // heatmap whose time span differs).
          await expect
            .poll(
              async () => {
                const o = await windowMs(g);
                const tol = Math.max(o[2] as number, w0[2] as number);
                return (
                  Math.abs((o[0] as number) - (w0[0] as number)) <= tol &&
                  Math.abs((o[1] as number) - (w0[1] as number)) <= tol
                );
              },
              { message: `panel ${g} shows the same ms window as panel ${first}` },
            )
            .toBe(true);
          // not vacuous: the heatmap's window is a real zoom, narrower than its full range
          for (const h of heatIdx) {
            const wh = await windowMs(h);
            expect((wh[1] as number) - (wh[0] as number), `heatmap ${h} zoomed`).toBeLessThan(
              fullWidth.get(h) as number,
            );
          }
        } else {
          // Line panels are synced by ECharts by percent (their spans may differ).
          await expect
            .poll(() => zoomOf(g), { message: `panel ${g} follows panel ${first}` })
            .toEqual(z0);
        }
      }
    }
  });
}

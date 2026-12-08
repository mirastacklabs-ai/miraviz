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
const MULTI_TIME = new Set(["service-health.html", "dark-dashboard.html"]);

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
    const first = groups[0] as number;
    const before = await zoomOf(first);
    expect(before).toEqual({ start: 0, end: 100 });
    // Zoom the first time panel with the mouse wheel, as a user would.
    const box = await bodies.nth(first).boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(
      (box?.x ?? 0) + (box?.width ?? 0) / 2,
      (box?.y ?? 0) + (box?.height ?? 0) / 2,
    );
    await page.mouse.wheel(0, -600);
    await expect.poll(async () => (await zoomOf(first))?.end ?? 100).toBeLessThan(100);
    const z0 = await zoomOf(first);
    for (const g of groups.slice(1)) {
      await expect
        .poll(() => zoomOf(g), { message: `panel ${g} follows panel ${first}` })
        .toEqual(z0);
    }
  });
}

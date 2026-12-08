// D-167/D-169: a toolbox brush on a line panel and a wheel zoom on a heatmap must leave every time panel on the same
// ms window. Toolbox dataZoom models have identical auto ids on every chart, so ECharts' connect could
// re-dispatch a brush with the origin's units (column indices vs epoch ms) to the other charts.
import { expect, test } from "@playwright/test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const PAGE = pathToFileURL(resolve("gallery", "prometheus-latency.html")).href;

type Chart = {
  getOption(): {
    xAxis: Array<{ mvTimes?: number[] }>;
    dataZoom: Array<{ startValue?: number; endValue?: number; start?: number; end?: number }>;
  };
};

test("toolbox brush (line) and wheel zoom (heatmap) keep the line and the heatmap on the same ms window", async ({
  page,
}) => {
  await page.goto(PAGE);
  await expect(page.locator("section.mv-panel .mv-body > *").first()).toBeAttached();
  const bodies = page.locator("section.mv-panel .mv-body");
  const n = await bodies.count();
  type Win = { ms: [number, number]; heat: boolean; times: number[] | null };
  // Epoch-ms window of a panel. A toolbox brush lives in an internal dataZoom model that getOption() does not list,
  // so a line panel is read from its pixel edges; a heatmap from its x dataZoom, mapped through xAxis.mvTimes.
  const read = (i: number): Promise<Win> =>
    bodies.nth(i).evaluate((el) => {
      type C = Chart & {
        convertFromPixel(f: object, v: number): number;
        getModel(): {
          getComponent(
            k: string,
            i: number,
          ): { coordinateSystem: { getRect(): { x: number; width: number } } };
        };
      };
      const w = window as unknown as { echarts: { getInstanceByDom(e: Element): C } };
      const c = w.echarts.getInstanceByDom(el);
      const o = c.getOption();
      const t = o.xAxis[0]?.mvTimes ?? null;
      if (t === null) {
        const r = c.getModel().getComponent("grid", 0).coordinateSystem.getRect();
        const ms: [number, number] = [
          c.convertFromPixel({ xAxisIndex: 0 }, r.x),
          c.convertFromPixel({ xAxisIndex: 0 }, r.x + r.width),
        ];
        return { ms, heat: false, times: null };
      }
      const z = o.dataZoom[0] as { startValue: number; endValue: number };
      const at = (x: number): number => {
        const k = Math.min(Math.max(x, 0), t.length - 1);
        const lo = Math.floor(k);
        const hi = Math.min(lo + 1, t.length - 1);
        return (t[lo] as number) + ((t[hi] as number) - (t[lo] as number)) * (k - lo);
      };
      return { ms: [at(z.startValue), at(z.endValue)] as [number, number], heat: true, times: t };
    });
  const wins = await Promise.all([...Array(n).keys()].map(read));
  const heat = wins.findIndex((w) => w.heat);
  const line = wins.findIndex((w) => !w.heat);
  expect(heat, "a heatmap panel").toBeGreaterThanOrEqual(0);
  expect(line, "a line panel").toBeGreaterThanOrEqual(0);
  const full = wins[line]?.ms as [number, number];

  // The heatmap has no brush toolbox (D-169): its brush would be re-dispatched by connect in the line's units.
  expect(
    await bodies.nth(heat).evaluate((el) =>
      Object.hasOwn(
        (
          window as unknown as {
            echarts: { getInstanceByDom(e: Element): { getOption(): object } };
          }
        ).echarts
          .getInstanceByDom(el)
          .getOption(),
        "toolbox",
      ),
    ),
    "heatmap toolbox",
  ).toBe(false);

  for (const src of [line, heat]) {
    const box = await bodies.nth(src).boundingBox();
    expect(box).not.toBeNull();
    const x0 = box?.x ?? 0;
    const y0 = box?.y ?? 0;
    const w = box?.width ?? 0;
    const h = box?.height ?? 0;
    if (src === line) {
      // the toolbox zoom button (top right; the zoom icon is the left of the two), then brush a band
      await page.mouse.click(x0 + w - 43, y0 + 14);
      await page.mouse.move(x0 + w * 0.35, y0 + h * 0.4);
      await page.mouse.down();
      await page.mouse.move(x0 + w * 0.6, y0 + h * 0.5, { steps: 8 });
      await page.mouse.up();
      // the brush mode stays on (connect shares it with the heatmap) until the button is clicked again
      await page.mouse.click(x0 + w - 43, y0 + 14);
    } else {
      await page.mouse.move(x0 + w / 2, y0 + h / 2);
      await page.mouse.wheel(0, -2000);
    }
    await expect
      .poll(async () => (await read(src)).ms[1] - (await read(src)).ms[0], {
        message: `the zoom on panel ${src} narrowed it`,
      })
      .toBeLessThan(((wins[src]?.ms[1] ?? 0) - (wins[src]?.ms[0] ?? 0)) * 0.97);
    const ref = await read(src);
    expect(ref.ms[0], "epoch ms, not an index").toBeGreaterThan(1e12);
    for (let i = 0; i < n; i++) {
      if (i === src) continue;
      await expect
        .poll(
          async () => {
            const o = await read(i);
            const half = o.times === null ? 1 : ((o.times[1] ?? 0) - (o.times[0] ?? 0)) / 2;
            return Math.max(Math.abs(o.ms[0] - ref.ms[0]), Math.abs(o.ms[1] - ref.ms[1])) <= half;
          },
          { message: `panel ${i} shows the same ms window as panel ${src}` },
        )
        .toBe(true);
    }
    // back to the full range: the line's toolbox "restore" button, the heatmap's inside zoom by dispatch
    if (src === line) await page.mouse.click(x0 + w - 21, y0 + 14);
    await bodies.nth(heat).evaluate((el) => {
      const g = window as unknown as {
        echarts: { getInstanceByDom(e: Element): { dispatchAction(a: object): void } };
      };
      g.echarts
        .getInstanceByDom(el)
        .dispatchAction({ type: "dataZoom", dataZoomIndex: 0, start: 0, end: 100 });
    });
    await expect
      .poll(async () => {
        const o = await read(line);
        return o.ms[1] - o.ms[0];
      })
      .toBeGreaterThan((full[1] - full[0]) * 0.99);
  }
});

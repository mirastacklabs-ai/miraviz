// C1 / D-121 (M6 "log table scrolls smoothly"): a 100k-line page (the LG5 generator, nothing committed) is rendered by the
// CLI; the table viewport is scrolled top to bottom in 60 steps. The DOM stays virtualized (<= 200 row elements), the
// scroll reaches the last row, and no long task (> 200 ms) occurs while scrolling.
import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { SPEC, fixture } from "../support/log-fixture.js";
import { watch } from "./watch.js";

const BUNDLE = resolve("plugin/bin/miraviz.mjs");
let dir = "";

test.beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "miraviz-c1-logs-"));
  writeFileSync(join(dir, "app.ndjson"), fixture().text);
  writeFileSync(join(dir, "big.miraviz.json"), JSON.stringify(SPEC));
  const r = spawnSync(
    process.execPath,
    [BUNDLE, "render", "big.miraviz.json", "--html", "--out", "out", "--json"],
    {
      cwd: dir,
      encoding: "utf8",
      maxBuffer: 1 << 26,
    },
  );
  if (r.status !== 0) throw new Error(`render failed: ${r.stdout}${r.stderr}`);
});
test.afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("100k-line log table scrolls smoothly (virtualized, reaches the end, no long task)", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const w = window as unknown as { __long: number[] };
    w.__long = [];
    const observer = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__long.push(e.duration);
    });
    observer.observe({ entryTypes: ["longtask"] });
    (window as unknown as { __observer: PerformanceObserver }).__observer = observer;
  });
  const w = await watch(page);
  await page.goto(pathToFileURL(join(dir, "out/big.html")).href);
  const viewport = page.locator("#mv-panel-lines .mv-table-viewport");
  await expect(viewport).toBeVisible();
  await expect(page.locator("#mv-panel-lines .mv-table-row").first()).toBeAttached();
  await page.waitForTimeout(500); // let page-load tasks finish; they are not part of the scroll

  const r = await viewport.evaluate(async (vp) => {
    const win = window as unknown as { __long: number[] };
    const rows = () => vp.querySelectorAll(".mv-table-row").length;
    const total = Number(vp.getAttribute("aria-rowcount")); // header + rows
    const max = vp.scrollHeight - vp.clientHeight;
    const frame = () => new Promise<void>((res) => requestAnimationFrame(() => res()));
    win.__long.length = 0;
    const steps = 60;
    let maxRows = rows();
    for (let i = 1; i <= steps; i++) {
      vp.scrollTop = Math.round((max * i) / steps);
      await frame();
      await frame();
      maxRows = Math.max(maxRows, rows());
    }
    // Long-task entries are delivered asynchronously: let two more frames pass, then drain the queue.
    await frame();
    await frame();
    await new Promise((res) => setTimeout(res, 100));
    const obs = (window as unknown as { __observer: PerformanceObserver }).__observer;
    for (const e of obs.takeRecords()) win.__long.push(e.duration);
    const last = vp.querySelector(".mv-table-row:last-child");
    return {
      steps,
      total,
      maxRows,
      atEnd: vp.scrollTop >= max - 1,
      lastIndex: Number(last?.getAttribute("aria-rowindex")),
      longTasks: win.__long.slice(),
    };
  });
  test.info().annotations.push({
    type: "scroll",
    description: `${r.steps} steps, rows in DOM <= ${r.maxRows} of ${r.total - 1}, long tasks: ${JSON.stringify(r.longTasks)}`,
  });
  expect(r.total - 1).toBe(10_000); // the newest 10k lines (D-11)
  expect(r.maxRows).toBeLessThanOrEqual(200);
  expect(r.atEnd).toBe(true);
  expect(r.lastIndex).toBe(r.total); // the last row of the table is rendered
  expect(Math.max(0, ...r.longTasks)).toBeLessThan(200);
  expect(w.errors).toEqual([]);
});

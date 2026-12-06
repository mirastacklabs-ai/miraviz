// contracts §5.10: the concrete PipelineDeps. A stage whose task has not landed is a stub that throws E_INTERNAL
// "not implemented" when called (contracts §1.4); each owner replaces its stub here.
import { MiravizError, type PipelineDeps } from "@miraviz/core";
import { parseFile } from "@miraviz/adapters";
import { createConnectorRuntime, loadEnv } from "@miraviz/connectors";
import { logTableData, renderPage, renderTableSvg } from "@miraviz/html";
import { buildFlameTree, flameWidgetData, renderFlameSvg } from "@miraviz/render-flame";
import {
  buildWaterfall,
  renderWaterfallSvg,
  traceList,
  traceListScatterOption,
  traceListTable,
} from "@miraviz/render-trace";
import { buildOption, renderOptionSvg } from "@miraviz/render-echarts";
import { rasterize } from "@miraviz/raster";
import { themes } from "@miraviz/themes";
import { summarize } from "@miraviz/profile";
import { applyTransforms, downsample, shapeOf } from "@miraviz/transform";
import { readSnapshot, snapshotPath, writeSnapshot } from "@miraviz/snapshot";
import { VERSION } from "./cli.js";
import { loadSourcesConfig } from "./sources-config.js";
import type { Deps } from "./sources-cmd.js";

export function createDeps(cwd: string, deps: Deps): PipelineDeps {
  return {
    version: VERSION,
    cwd,
    clock: deps.clock ?? { nowMs: () => Date.now() },
    loadSources: () => {
      const { config, diagnostics } = loadSourcesConfig(cwd, { required: false });
      if (diagnostics.length > 0) throw new MiravizError(diagnostics);
      return config;
    },
    connectors: (config) =>
      createConnectorRuntime({ config, env: deps.env ?? loadEnv(cwd), ...deps.runtime }),
    adapters: { parseFile },
    snapshots: { path: snapshotPath, read: readSnapshot, write: writeSnapshot },
    transform: { apply: applyTransforms, shapeOf, downsample },
    profile: { summarize },
    echarts: { buildOption, renderSvg: renderOptionSvg },
    flame: { build: buildFlameTree, widgetData: flameWidgetData, svg: renderFlameSvg },
    trace: {
      waterfall: buildWaterfall,
      waterfallSvg: renderWaterfallSvg,
      list: traceList,
      listTable: traceListTable,
      listScatter: traceListScatterOption,
    },
    html: { renderPage, tableSvg: renderTableSvg, logTable: logTableData },
    raster: { rasterize },
    themes,
    ...deps.stages,
  };
}

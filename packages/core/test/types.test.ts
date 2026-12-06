// Type-level tests: checked by `pnpm typecheck` (tsc); the runtime assertions are no-ops.
import { describe, expectTypeOf, it } from "vitest";
import type {
  ApplyTransformsFn,
  BuildFlameTreeFn,
  BuildOptionFn,
  BuildWaterfallFn,
  DownsampleFn,
  FlameWidgetDataFn,
  LogTableDataFn,
  NormalizedLevel,
  ParseFileFn,
  PipelineDeps,
  RasterizeFn,
  ReadSnapshotFn,
  RenderFlameSvgFn,
  RenderOptionSvgFn,
  RenderPageFn,
  RenderTableSvgFn,
  RenderWaterfallSvgFn,
  ShapeOfFn,
  SnapshotPathFn,
  SummarizeFn,
  ThemeName,
  ThemeTokens,
  TraceListFn,
  TraceListScatterOptionFn,
  TraceListTableFn,
  WriteSnapshotFn,
} from "../src/index.js";
import type {
  NormalizedLevel as ThemeLevel,
  ThemeName as TN,
  ThemeTokens as TT,
} from "@miraviz/themes";

type FnKeys<T> = {
  [K in keyof T]: T[K] extends (...args: never[]) => unknown ? K : never;
}[keyof T];

describe("PipelineDeps uses only NameFn aliases (§1.3)", () => {
  it("types every stage function with its alias", () => {
    expectTypeOf<PipelineDeps["adapters"]["parseFile"]>().toEqualTypeOf<ParseFileFn>();
    expectTypeOf<PipelineDeps["snapshots"]["path"]>().toEqualTypeOf<SnapshotPathFn>();
    expectTypeOf<PipelineDeps["snapshots"]["read"]>().toEqualTypeOf<ReadSnapshotFn>();
    expectTypeOf<PipelineDeps["snapshots"]["write"]>().toEqualTypeOf<WriteSnapshotFn>();
    expectTypeOf<PipelineDeps["transform"]["apply"]>().toEqualTypeOf<ApplyTransformsFn>();
    expectTypeOf<PipelineDeps["transform"]["shapeOf"]>().toEqualTypeOf<ShapeOfFn>();
    expectTypeOf<PipelineDeps["transform"]["downsample"]>().toEqualTypeOf<DownsampleFn>();
    expectTypeOf<PipelineDeps["profile"]["summarize"]>().toEqualTypeOf<SummarizeFn>();
    expectTypeOf<PipelineDeps["echarts"]["buildOption"]>().toEqualTypeOf<BuildOptionFn>();
    expectTypeOf<PipelineDeps["echarts"]["renderSvg"]>().toEqualTypeOf<RenderOptionSvgFn>();
    expectTypeOf<PipelineDeps["flame"]["build"]>().toEqualTypeOf<BuildFlameTreeFn>();
    expectTypeOf<PipelineDeps["flame"]["widgetData"]>().toEqualTypeOf<FlameWidgetDataFn>();
    expectTypeOf<PipelineDeps["flame"]["svg"]>().toEqualTypeOf<RenderFlameSvgFn>();
    expectTypeOf<PipelineDeps["trace"]["waterfall"]>().toEqualTypeOf<BuildWaterfallFn>();
    expectTypeOf<PipelineDeps["trace"]["waterfallSvg"]>().toEqualTypeOf<RenderWaterfallSvgFn>();
    expectTypeOf<PipelineDeps["trace"]["list"]>().toEqualTypeOf<TraceListFn>();
    expectTypeOf<PipelineDeps["trace"]["listTable"]>().toEqualTypeOf<TraceListTableFn>();
    expectTypeOf<PipelineDeps["trace"]["listScatter"]>().toEqualTypeOf<TraceListScatterOptionFn>();
    expectTypeOf<PipelineDeps["html"]["renderPage"]>().toEqualTypeOf<RenderPageFn>();
    expectTypeOf<PipelineDeps["html"]["tableSvg"]>().toEqualTypeOf<RenderTableSvgFn>();
    expectTypeOf<PipelineDeps["html"]["logTable"]>().toEqualTypeOf<LogTableDataFn>();
    expectTypeOf<PipelineDeps["raster"]["rasterize"]>().toEqualTypeOf<RasterizeFn>();
  });

  it("has no other function members (only the injected hooks at the top level)", () => {
    expectTypeOf<FnKeys<PipelineDeps>>().toEqualTypeOf<"loadSources" | "connectors">();
    expectTypeOf<keyof PipelineDeps["adapters"]>().toEqualTypeOf<"parseFile">();
    expectTypeOf<keyof PipelineDeps["snapshots"]>().toEqualTypeOf<"path" | "read" | "write">();
    expectTypeOf<keyof PipelineDeps["transform"]>().toEqualTypeOf<
      "apply" | "shapeOf" | "downsample"
    >();
    expectTypeOf<keyof PipelineDeps["profile"]>().toEqualTypeOf<"summarize">();
    expectTypeOf<keyof PipelineDeps["echarts"]>().toEqualTypeOf<"buildOption" | "renderSvg">();
    expectTypeOf<keyof PipelineDeps["flame"]>().toEqualTypeOf<"build" | "widgetData" | "svg">();
    expectTypeOf<keyof PipelineDeps["trace"]>().toEqualTypeOf<
      "waterfall" | "waterfallSvg" | "list" | "listTable" | "listScatter"
    >();
    expectTypeOf<keyof PipelineDeps["html"]>().toEqualTypeOf<
      "renderPage" | "tableSvg" | "logTable"
    >();
    expectTypeOf<keyof PipelineDeps["raster"]>().toEqualTypeOf<"rasterize">();
    expectTypeOf<PipelineDeps["clock"]>().toEqualTypeOf<{ nowMs(): number }>();
  });

  it("themes types are re-exported from @miraviz/themes unchanged", () => {
    expectTypeOf<ThemeName>().toEqualTypeOf<TN>();
    expectTypeOf<ThemeTokens>().toEqualTypeOf<TT>();
    expectTypeOf<NormalizedLevel>().toEqualTypeOf<ThemeLevel>();
    expectTypeOf<PipelineDeps["themes"]>().toEqualTypeOf<Readonly<Record<TN, TT>>>();
  });
});

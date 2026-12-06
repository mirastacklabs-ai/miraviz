import {
  MiravizError,
  type EChartsPanelInput,
  type JsonValue,
  type MetricData,
} from "@miraviz/core";

export type Obj = { [k: string]: JsonValue };

/** `$mv:<kind>[:arg]`; the arg may not contain ':' (the placeholder grammar), so such units are dropped. */
export function placeholder(kind: "value" | "time" | "tooltip", arg?: string): string {
  if (arg === undefined || arg === "" || arg.includes(":")) return `$mv:${kind}`;
  return `$mv:${kind}:${arg}`;
}

/** The panel's metric datasets, in panel.data order. Throws E_INTERNAL on any other kind. */
export function metricInputs(
  input: EChartsPanelInput,
): Array<{ dataId: string; data: MetricData }> {
  return input.inputs.map((i) => {
    if (i.data.kind !== "metric") {
      throw new MiravizError(
        "E_INTERNAL",
        `chart ${input.panel.chart} needs metric data, got ${i.data.kind}`,
      );
    }
    return { dataId: i.dataId, data: i.data };
  });
}

/** Display unit: `encoding.y.unit` overrides the first dataset's unit. */
export function unitOf(
  input: EChartsPanelInput,
  inputs: Array<{ data: MetricData }>,
): string | undefined {
  return input.panel.encoding?.y?.unit ?? inputs[0]?.data.meta.unit;
}

export function notImplemented(chart: string): never {
  throw new MiravizError("E_INTERNAL", `chart ${chart} is not implemented`);
}

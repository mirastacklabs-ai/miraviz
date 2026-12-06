// contracts §3.6: intent -> allowed charts, intent -> required final kind.
import type { Chart, Intent } from "../contracts/spec.js";
import type { PanelKind } from "../contracts/model.js";

export const INTENT_CHARTS: Readonly<Record<Intent, readonly Chart[]>> = {
  trend: ["line", "area"],
  distribution: ["histogram", "heatmap", "boxplot"],
  ranking: ["bar-horizontal"],
  comparison: ["line", "bar-grouped"],
  composition: ["area-stacked", "bar-stacked"],
  correlation: ["line-dual-axis", "scatter"],
  "single-value": ["stat", "gauge"],
  "log-volume": ["bar"],
  "log-table": ["table"],
  "trace-waterfall": ["waterfall"],
  "trace-list": ["scatter", "table"],
  flame: ["flamegraph"],
  "flame-diff": ["flamegraph"],
};

export const INTENT_KIND: Readonly<Record<Intent, PanelKind>> = {
  trend: "metric",
  distribution: "metric",
  ranking: "metric",
  comparison: "metric",
  composition: "metric",
  correlation: "metric",
  "single-value": "metric",
  "log-volume": "metric",
  "log-table": "log",
  "trace-waterfall": "trace",
  "trace-list": "trace",
  flame: "profile",
  "flame-diff": "profile-diff",
};

/** Charts that can show `kind` at all (union over the intents that require it), sorted. */
export function chartsForKind(kind: PanelKind): Chart[] {
  const out = new Set<Chart>();
  for (const intent of Object.keys(INTENT_KIND) as Intent[]) {
    if (INTENT_KIND[intent] === kind) for (const c of INTENT_CHARTS[intent]) out.add(c);
  }
  return [...out].sort();
}

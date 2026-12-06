// DatasetShape (contracts §5.3, §5.4 definitions of spanOrders and gapsPct).
import type { DatasetShape, PanelDataset } from "@miraviz/core";

function round1(n: number): number {
  return Math.round(n * 10) / 10 + 0;
}

export function shapeOf(d: PanelDataset): DatasetShape {
  switch (d.kind) {
    case "metric": {
      const names = new Set<string>();
      let maxAbs = 0;
      let minAbs = Infinity;
      let start = Infinity;
      let end = -Infinity;
      for (const s of d.series) {
        for (const k of Object.keys(s.labels)) names.add(k);
        for (const [t, v] of s.points) {
          if (t < start) start = t;
          if (t > end) end = t;
          if (v === null) continue;
          const a = Math.abs(v);
          if (a > maxAbs) maxAbs = a;
          if (a !== 0 && a < minAbs) minAbs = a;
        }
      }
      let gapsPct = 0;
      const step = d.meta.step;
      if (step !== undefined && step > 0 && start <= end) {
        const expected = Math.floor((end - start) / step) + 1;
        let missing = 0;
        for (const s of d.series) {
          const have = s.points.reduce((c, p) => c + (p[1] === null ? 0 : 1), 0);
          missing += Math.max(expected - have, 0);
        }
        const total = expected * d.series.length;
        gapsPct = total > 0 ? round1((100 * missing) / total) : 0;
      }
      const shape: DatasetShape = {
        kind: "metric",
        labels: [...names].sort(),
        metricType: d.meta.type,
        seriesCount: d.series.length,
        spanOrders: minAbs === Infinity ? 0 : round1(Math.log10(maxAbs / minAbs)),
        gapsPct,
        truncation: d.truncation,
      };
      if (d.meta.unit !== undefined) shape.unit = d.meta.unit;
      return shape;
    }
    case "log": {
      const names = new Set<string>(["level"]);
      for (const e of d.entries) for (const k of Object.keys(e.labels)) names.add(k);
      return {
        kind: "log",
        labels: [...names].sort(),
        seriesCount: d.entries.length,
        truncation: d.truncation,
      };
    }
    case "trace":
      return {
        kind: "trace",
        labels: [],
        seriesCount: new Set(d.spans.map((s) => s.traceId)).size,
        truncation: d.truncation,
      };
    case "profile":
      return {
        kind: "profile",
        labels: [],
        seriesCount: new Set(d.samples.map((s) => JSON.stringify(s.stack))).size,
        truncation: d.truncation,
      };
    case "profile-diff":
      return {
        kind: "profile-diff",
        labels: [],
        seriesCount: new Set(d.samples.map((s) => JSON.stringify(s.stack))).size,
        truncation: d.truncation,
      };
  }
}

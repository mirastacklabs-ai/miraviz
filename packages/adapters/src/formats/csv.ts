// contracts §5.1.2: CSV, long (`timestamp,<label cols…>,value`) or wide (one series per column).
import { MiravizError, nullProtoRecord } from "@miraviz/core";
import type { Adapter, Labels } from "@miraviz/core";
import { MetricCollector } from "../util/collector.js";
import type { SeriesBuilder } from "../util/collector.js";
import { readCsvRows, splitCsvLine } from "../util/csv.js";
import { finishMetric } from "../util/finish.js";
import { toEpochMs } from "../util/time.js";
import { sampleValue } from "../util/values.js";

const bad = (detail: string): MiravizError => new MiravizError("E_PARSE", detail);
const isTimeHeader = (h: string): boolean => {
  const l = h.trim().toLowerCase();
  return l === "timestamp" || l === "time";
};

export const csv: Adapter = {
  format: "csv",
  kind: "metric",
  detect({ head }) {
    try {
      let text = new TextDecoder().decode(head);
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      const first = text.split(/\r\n|\n|\r/, 1)[0] ?? "";
      if (!first.includes(",")) return false;
      return splitCsvLine(first).some(isTimeHeader);
    } catch {
      return false;
    }
  },
  async parse(input, opts) {
    const collector = new MetricCollector(opts.limits);
    let header: string[] | null = null;
    let timeCol = -1;
    let valueCol = -1; // long format when >= 0
    let labelCols: Array<{ index: number; name: string }> = [];
    let wide: Array<{ index: number; builder: SeriesBuilder | null }> = [];
    const longCache = new Map<string, SeriesBuilder | null>();

    for await (const row of readCsvRows(input, { maxBytes: opts.maxBytes })) {
      const cells = row.cells;
      if (header === null) {
        header = cells.map((c) => c.trim());
        timeCol = header.findIndex(isTimeHeader);
        if (timeCol < 0) throw bad('header has no "timestamp" or "time" column');
        valueCol = header.findIndex((h, i) => i !== timeCol && h.toLowerCase() === "value");
        if (valueCol >= 0) {
          labelCols = header
            .map((name, index) => ({ index, name }))
            .filter((c) => c.index !== timeCol && c.index !== valueCol);
        } else {
          wide = header
            .map((name, index) => ({ index, name }))
            .filter((c) => c.index !== timeCol)
            .map((c) => ({
              index: c.index,
              builder: collector.series(nullProtoRecord([["series", c.name]])),
            }));
        }
        continue;
      }
      if (cells.length !== header.length) {
        throw bad(`line ${row.line} has ${cells.length} columns, expected ${header.length}`);
      }
      let ts: number;
      try {
        ts = toEpochMs((cells[timeCol] as string).trim(), "timestamp");
      } catch {
        throw bad(`line ${row.line}: "${header[timeCol]}" is not a valid time`);
      }
      const num = (cell: string, col: string): number | null => {
        try {
          return sampleValue(cell, "value");
        } catch {
          throw bad(`line ${row.line}: column "${col}" is not a number`);
        }
      };
      if (valueCol >= 0) {
        const value = num(cells[valueCol] as string, header[valueCol] as string);
        const tupleKey = labelCols.map((c) => cells[c.index] as string).join("\u0000");
        let b = longCache.get(tupleKey);
        if (b === undefined) {
          const entries: Array<[string, string]> = [];
          for (const c of labelCols) {
            const v = cells[c.index] as string;
            if (v !== "") entries.push([c.name, v]);
          }
          const labels: Labels = nullProtoRecord(entries);
          b = collector.series(labels);
          if (longCache.size < 100000) longCache.set(tupleKey, b);
        }
        if (b !== null) b.push(ts, value);
      } else {
        for (const c of wide) {
          if (c.builder === null) continue;
          c.builder.push(ts, num(cells[c.index] as string, header[c.index] as string));
        }
      }
    }
    if (header === null) throw bad("file is empty");
    return { dataset: finishMetric(collector, opts), format: "csv" };
  },
};

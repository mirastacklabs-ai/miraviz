// Browser-safe (no Node APIs). contracts §5.5: swaps `$mv:` placeholder strings for formatter functions.
import type { EChartsOptionJson } from "./contracts/render.js";
import { escapeHtml } from "./escape.js";
import { formatTime, formatValue } from "./format.js";

const PLACEHOLDER = /^\$mv:(value|time|tooltip)(:[^:]*)?$/;
type Precision = "ms" | "s" | "min" | "day";

function precisionOf(arg: string | undefined): Precision {
  return arg === "ms" || arg === "s" || arg === "min" || arg === "day" ? arg : "s";
}
function unitOf(arg: string | undefined): string | undefined {
  return arg === undefined || arg === "" ? undefined : arg;
}
function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

interface TipParam {
  marker?: unknown;
  seriesName?: unknown;
  value?: unknown;
  axisValue?: unknown;
}

function tooltip(unit: string | undefined): (params: unknown) => string {
  return (params) => {
    const list = (Array.isArray(params) ? params : [params]) as TipParam[];
    const lines: string[] = [];
    const first = list[0];
    const axis = num(first?.axisValue);
    if (axis !== null) lines.push(escapeHtml(formatTime(axis, "s")));
    else if (typeof first?.axisValue === "string") lines.push(escapeHtml(first.axisValue));
    for (const p of list) {
      const raw = Array.isArray(p.value) ? p.value[p.value.length - 1] : p.value;
      const n = num(raw);
      const text = n !== null || raw === null ? formatValue(n, unit) : String(raw);
      // `marker` is ECharts-generated markup (a coloured dot); every data-derived string is escaped.
      const marker = typeof p.marker === "string" ? p.marker : "";
      lines.push(`${marker}${escapeHtml(String(p.seriesName ?? ""))}: ${escapeHtml(text)}`);
    }
    return lines.join("<br/>");
  };
}

function replacement(kind: string, arg: string | undefined): unknown {
  switch (kind) {
    case "value":
      return (v: unknown) => formatValue(num(v), unitOf(arg));
    case "time":
      return (v: unknown) => {
        const n = num(v);
        return n === null ? "" : formatTime(n, precisionOf(arg));
      };
    default:
      return tooltip(unitOf(arg));
  }
}

/** Only strings directly under these keys are hydrated (C-Q03, D-153): every other string (series `data`, `name`,
 *  category and legend labels, ...) stays a string, so a data value equal to "$mv:time" is never turned into a
 *  function (untrusted data, contracts §5.8). */
const FORMATTER_KEYS: ReadonlySet<string> = new Set(["formatter", "valueFormatter"]);

function walk(v: unknown, key?: string): unknown {
  if (typeof v === "string") {
    if (key === undefined || !FORMATTER_KEYS.has(key)) return v;
    const m = PLACEHOLDER.exec(v);
    return m ? replacement(m[1] as string, m[2]?.slice(1)) : v;
  }
  if (Array.isArray(v)) return v.map((x) => walk(x));
  if (v !== null && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      // defineProperty, so a "__proto__" key becomes an own property instead of setting the prototype
      Object.defineProperty(out, k, {
        value: walk(x, k),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  }
  return v;
}

/** Returns a copy of the option with every `$mv:value|time|tooltip[:arg]` string replaced by a function,
 *  but only under `formatter` / `valueFormatter` keys (see FORMATTER_KEYS). */
export function hydrateOption(o: EChartsOptionJson): unknown {
  return walk(o);
}

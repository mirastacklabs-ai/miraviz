// contracts §5.4: log summary.
import {
  MiravizError,
  normalizeLevel,
  sanitizeText,
  type LabelSummary,
  type LogData,
  type LogSummary,
  type NormalizedLevel,
  type SummarySource,
} from "@miraviz/core";
import type { Caps } from "./caps.js";
import { isoOrSanitized, sourceOf } from "./metric.js";
import { messageTemplate } from "./template.js";

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const MAX_MS = 8.64e15; // Date's range
const iso = (ms: number): string => {
  if (!Number.isFinite(ms) || Math.abs(ms) > MAX_MS) {
    throw new MiravizError("E_PARSE", "timestamp is outside the supported range");
  }
  return new Date(ms).toISOString();
};
/** Label text is sanitized once, up front, at the initial caps (names 64, values 40); the ladder only shortens further. */
const NAME_CAP = 64;
const VALUE_CAP = 40;
const HIGH_CARDINALITY = 50;
// Notes (D-83): label cardinality is counted on values already cut to VALUE_CAP (40 units); empty values are never
// sampled; levels with equal counts are ordered alphabetically; merged label names union their value sets.

interface Stats {
  count: number;
  levels: Array<{ level: NormalizedLevel; count: number }>;
  labels: Map<string, Set<string>>;
  templates: Map<string, number>;
  startMs: number;
  endMs: number;
}

function stats(d: LogData): Stats {
  const levelCounts = new Map<NormalizedLevel, number>();
  const labels = new Map<string, Set<string>>();
  const templates = new Map<string, number>();
  let startMs = Infinity;
  let endMs = -Infinity;
  for (const e of d.entries) {
    // Adapters emit finite ts; a non-finite one is skipped for the range but still counted (Q03).
    if (Number.isFinite(e.ts)) {
      if (e.ts < startMs) startMs = e.ts;
      if (e.ts > endMs) endMs = e.ts;
    }
    const lv = normalizeLevel(e.level);
    levelCounts.set(lv, (levelCounts.get(lv) ?? 0) + 1);
    for (const raw of Object.keys(e.labels)) {
      const k = sanitizeText(raw, NAME_CAP);
      if (k === "") continue;
      let set = labels.get(k);
      if (set === undefined) labels.set(k, (set = new Set()));
      set.add(sanitizeText(e.labels[raw] as string, VALUE_CAP));
    }
    const t = messageTemplate(e.message);
    templates.set(t, (templates.get(t) ?? 0) + 1);
  }
  const empty = startMs === Infinity;
  if (empty && d.entries.length > 0) {
    throw new MiravizError("E_INTERNAL", "log summary: no finite timestamp");
  }
  return {
    count: d.entries.length,
    levels: [...levelCounts.entries()]
      .map(([level, count]) => ({ level, count }))
      .sort((a, b) => b.count - a.count || cmp(a.level, b.level)),
    labels,
    templates,
    startMs: empty ? 0 : startMs,
    endMs: empty ? 0 : endMs,
  };
}

/** Returns a builder: stats are computed once, then re-shaped (cut, merged, sorted) for each set of caps. */
export function logBuilder(
  d: LogData,
  source: SummarySource,
): (caps: Readonly<Caps>) => LogSummary {
  const st = stats(d);
  const empty = d.entries.length === 0;
  const range = "source" in source ? source.time : null;

  // Most ladder steps leave the name cap and the template cap unchanged, so both merges are memoised per cap value.
  const mergedByCap = new Map<number, Map<string, Set<string>>>();
  const mergedLabels = (cap: number): Map<string, Set<string>> => {
    let m = mergedByCap.get(cap);
    if (m !== undefined) return m;
    // Names that collide after the cut are merged: their value sets are unioned (Q07).
    m = new Map<string, Set<string>>();
    for (const [name, values] of st.labels) {
      const n = sanitizeText(name, cap);
      if (n === "") continue;
      let set = m.get(n);
      if (set === undefined) m.set(n, (set = new Set()));
      for (const v of values) set.add(v);
    }
    mergedByCap.set(cap, m);
    return m;
  };
  const templatesByCap = new Map<number, Array<{ template: string; count: number }>>();
  const sortedTemplates = (cap: number): Array<{ template: string; count: number }> => {
    let t = templatesByCap.get(cap);
    if (t !== undefined) return t;
    const tmap = new Map<string, number>();
    for (const [tpl, c] of st.templates) {
      const cut = sanitizeText(tpl, cap);
      if (cut === "") continue;
      tmap.set(cut, (tmap.get(cut) ?? 0) + c);
    }
    t = [...tmap.entries()]
      .map(([template, count]) => ({ template, count }))
      .sort((x, y) => y.count - x.count || cmp(x.template, y.template));
    templatesByCap.set(cap, t);
    return t;
  };
  const namesByCap = new Map<number, string[]>();

  return (caps) => {
    const merged = mergedLabels(caps.labelName);
    let names = namesByCap.get(caps.labelName);
    if (names === undefined) namesByCap.set(caps.labelName, (names = [...merged.keys()].sort(cmp)));
    const labels: LabelSummary[] = names.slice(0, caps.labels).map((n) => {
      const values = merged.get(n) as Set<string>;
      const out: LabelSummary = { name: n, cardinality: values.size };
      if (values.size > HIGH_CARDINALITY) out.highCardinality = true;
      else if (caps.sampleItems > 0) {
        const cut = new Set<string>();
        for (const v of values) {
          const c = sanitizeText(v, caps.sampleChars);
          if (c !== "") cut.add(c);
        }
        out.sample = [...cut].sort(cmp).slice(0, caps.sampleItems);
      }
      return out;
    });

    // Templates are cut, re-merged, ordered count desc then template asc (memoised above).
    const templates = sortedTemplates(caps.templateChars).slice(0, caps.templates);

    const hints: string[] = [];
    if (empty) hints.push("no log lines");
    [...merged.entries()]
      .filter(([, v]) => v.size > HIGH_CARDINALITY)
      .sort((a, b) => b[1].size - a[1].size || cmp(a[0], b[0]))
      .forEach(([n]) => hints.push(`${n} is high-cardinality: group or top-k`));
    // One slot is always reserved for the first truncation hint (Q05); the other hints fill the rest.
    const trunc = d.truncation.hits.map((h) => `truncated at ${h.limit}=${h.max}`);
    const room = Math.max(0, caps.hints - (trunc.length > 0 ? 1 : 0));
    const picked = [...hints.slice(0, room), ...trunc].slice(0, caps.hints);
    const uniqueHints = [...new Set(picked.map((h) => sanitizeText(h, 120)))];

    const log: LogSummary["log"] = {
      count: st.count,
      levels: st.levels,
      labels,
      time: {
        start: empty && range !== null ? isoOrSanitized(range.from) : iso(st.startMs),
        end: empty && range !== null ? isoOrSanitized(range.to) : iso(st.endMs),
      },
      templates,
    };
    if (names.length > labels.length) log.labelsOmitted = names.length - labels.length;

    return {
      kind: "log",
      source: sourceOf(source, caps),
      truncated: d.truncation.truncated,
      hints: uniqueHints,
      log,
    };
  };
}

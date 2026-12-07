// contracts §9: `miraviz profile <data-file|snapshot>`. Never touches the network.
import { parseFile } from "@miraviz/adapters";
import { canonicalJson, profileFile, sanitizeText, type ShapeSummary } from "@miraviz/core";
import { summarize } from "@miraviz/profile";
import { bytes, failFrom, usage, type Deps, type Io } from "./sources-cmd.js";

export const PROFILE_USAGE = "profile <data-file|snapshot> [--json]";
const CAP = 4096;

/** `key: value` lines, most useful first, so that dropping tail lines (never needed in practice) loses least. */
export function humanLines(s: ShapeSummary): string[] {
  // Defence in depth: the summary is already sanitized by @miraviz/profile; every string is cleaned again here.
  const clean = (x: string): string => sanitizeText(x, 1024);
  const lines: string[] = [`kind: ${s.kind}`];
  const src = s.source;
  lines.push(`source.file: ${clean(src.file)}`, `source.format: ${clean(src.format)}`);
  if ("source" in src) {
    lines.push(
      `source.source: ${clean(src.source)}`,
      `source.connector: ${clean(src.connector)}`,
      `source.query: ${clean(src.query)}`,
      `source.time: ${src.time === null ? "none" : `${clean(src.time.from)} .. ${clean(src.time.to)}`}`,
    );
  }
  lines.push(`truncated: ${s.truncated}`);
  s.hints.forEach((h, i) => lines.push(`hints[${i}]: ${clean(h)}`));
  if (s.kind === "metric") {
    const m = s.metric;
    if (m.name !== undefined) lines.push(`metric.name: ${clean(m.name)}`);
    lines.push(`metric.inferredType: ${clean(m.inferredType)}`);
    if (m.unit !== undefined) lines.push(`metric.unit: ${clean(m.unit)}`);
    lines.push(
      `metric.seriesCount: ${m.seriesCount}`,
      `metric.time.start: ${clean(m.time.start)}`,
      `metric.time.end: ${clean(m.time.end)}`,
    );
    if (m.time.stepSec !== undefined) lines.push(`metric.time.stepSec: ${m.time.stepSec}`);
    lines.push(
      `metric.time.points: ${m.time.points}`,
      `metric.time.gapsPct: ${m.time.gapsPct}`,
      `metric.value.min: ${m.value.min === null ? "null" : m.value.min}`,
      `metric.value.max: ${m.value.max === null ? "null" : m.value.max}`,
      `metric.value.spanOrders: ${m.value.spanOrders}`,
    );
    if (m.labelsOmitted !== undefined) lines.push(`metric.labelsOmitted: ${m.labelsOmitted}`);
    m.labels.forEach((l, i) => {
      const extra = [
        l.role !== undefined ? `role=${clean(l.role)}` : "",
        l.highCardinality ? "highCardinality" : "",
        l.sample !== undefined ? `sample=${clean(JSON.stringify(l.sample))}` : "",
      ].filter((x) => x !== "");
      lines.push(
        `metric.labels[${i}]: ${clean(l.name)} cardinality=${l.cardinality}${extra.map((x) => ` ${x}`).join("")}`,
      );
    });
  }
  if (s.kind === "log") {
    const l = s.log;
    lines.push(
      `log.count: ${l.count}`,
      `log.time.start: ${clean(l.time.start)}`,
      `log.time.end: ${clean(l.time.end)}`,
    );
    l.levels.forEach((v, i) => lines.push(`log.levels[${i}]: ${clean(v.level)} ${v.count}`));
    if (l.labelsOmitted !== undefined) lines.push(`log.labelsOmitted: ${l.labelsOmitted}`);
    l.labels.forEach((x, i) => {
      const extra = [
        x.highCardinality ? "highCardinality" : "",
        x.sample !== undefined ? `sample=${clean(JSON.stringify(x.sample))}` : "",
      ].filter((e) => e !== "");
      lines.push(
        `log.labels[${i}]: ${clean(x.name)} cardinality=${x.cardinality}${extra.map((e) => ` ${e}`).join("")}`,
      );
    });
    l.templates.forEach((tp, i) =>
      lines.push(`log.templates[${i}]: ${tp.count} ${clean(tp.template)}`),
    );
  }
  if (s.kind === "trace") {
    const t = s.trace;
    lines.push(
      `trace.traceCount: ${t.traceCount}`,
      `trace.spanCount: ${t.spanCount}`,
      `trace.maxDepth: ${t.maxDepth}`,
      `trace.durationMs.min: ${t.durationMs.min}`,
      `trace.durationMs.max: ${t.durationMs.max}`,
      `trace.time.start: ${clean(t.time.start)}`,
      `trace.time.end: ${clean(t.time.end)}`,
    );
    if (t.servicesOmitted !== undefined) lines.push(`trace.servicesOmitted: ${t.servicesOmitted}`);
    t.services.forEach((v, i) =>
      lines.push(`trace.services[${i}]: ${clean(v.name)} spans=${v.spans}`),
    );
  }
  if (s.kind === "profile") {
    const p = s.profile;
    lines.push(
      `profile.sampleCount: ${p.sampleCount}`,
      `profile.unit: ${clean(p.unit)}`,
      `profile.total: ${p.total}`,
      `profile.maxDepth: ${p.maxDepth}`,
    );
    p.topSelf.forEach((f, i) =>
      lines.push(`profile.topSelf[${i}]: ${clean(f.frame)} self=${f.self} selfPct=${f.selfPct}`),
    );
  }
  return lines;
}

/** Whole lines only, total <= 4096 bytes; a dropped tail is announced by a last `omitted:` line. */
export function humanText(s: ShapeSummary): string {
  const lines = humanLines(s);
  const full = lines.map((l) => `${l}\n`).join("");
  if (bytes(full) <= CAP) return full;
  const note = (n: number): string => `omitted: ${n} lines\n`;
  const kept: string[] = [];
  let used = 0;
  for (const l of lines) {
    const next = bytes(`${l}\n`);
    if (used + next + bytes(note(lines.length)) > CAP) break;
    kept.push(`${l}\n`);
    used += next;
  }
  return kept.join("") + note(lines.length - kept.length);
}

/** `args` are the arguments after `profile`, without `--json`. */
export async function profileCommand(
  args: string[],
  json: boolean,
  io: Io,
  deps: Deps,
): Promise<number> {
  try {
    if (args.includes("--help") || args.includes("-h")) {
      io.out(`Usage: miraviz ${PROFILE_USAGE}\n`);
      return 0;
    }
    const flag = args.find((a) => a.startsWith("-"));
    if (flag !== undefined)
      return usage(io, json, `unknown flag '${sanitizeText(flag, 100)}'`, "profile");
    if (args.length !== 1) {
      return usage(io, json, "profile needs exactly one data file or snapshot", "profile");
    }
    const summary = await profileFile(
      { cwd: deps.cwd ?? process.cwd(), adapters: { parseFile }, profile: { summarize } },
      args[0] as string,
    );
    io.out(json ? `${canonicalJson(summary)}\n` : humanText(summary));
    return 0;
  } catch (e) {
    return failFrom(e, io, json);
  }
}

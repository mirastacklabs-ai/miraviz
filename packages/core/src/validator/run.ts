// contracts §5.6: rule registry, runRules, sortDiagnostics.
import type { Diagnostic, Rule, RuleContext } from "../contracts/index.js";
import { comparePointers } from "../spec/compare.js";
import {
  dataRef,
  duplicateId,
  intentChart,
  path,
  queryShape,
  sourceUnknown,
  time,
} from "./rules/reference.js";
import { signalChart, transformKind, unknownLabel } from "./rules/semantic.js";

/**
 * Every rule, in registration order. Order never affects output (results are sorted). MT5 appends its seven
 * metric rules (counter-no-rate, hist-raw-buckets, too-many-series, unit-mix, log-scale, gaps, stacked-gauge) here.
 */
export const RULES: readonly Rule[] = [
  duplicateId,
  dataRef,
  time,
  sourceUnknown,
  queryShape,
  path,
  intentChart,
  transformKind,
  unknownLabel,
  signalChart,
];

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Errors before warnings; then pointer (segment-wise); then code; then message, suggestion and file (ties). */
export function sortDiagnostics(d: Diagnostic[]): Diagnostic[] {
  const sev = (x: Diagnostic): number => (x.severity === "error" ? 0 : 1);
  return [...d].sort(
    (a, b) =>
      sev(a) - sev(b) ||
      comparePointers(a.pointer, b.pointer) ||
      cmp(a.code, b.code) ||
      cmp(a.message, b.message) ||
      cmp(a.suggestion ?? "", b.suggestion ?? "") ||
      cmp(a.file ?? "", b.file ?? ""),
  );
}

/**
 * Runs the rules of one phase and returns sorted diagnostics.
 * - `reference`: reference rules; `needsConnectorType` rules only when the sources config is present.
 * - `post-data`: only when the sources config is absent, the `needsConnectorType` rules.
 * - `semantic`: semantic rules.
 */
export function runRules(
  ctx: RuleContext,
  phase: Rule["phase"] | "post-data",
  rules: readonly Rule[] = RULES,
): Diagnostic[] {
  const selected = rules.filter((r) => {
    if (phase === "post-data") return ctx.sources === null && r.needsConnectorType === true;
    if (r.phase !== phase) return false;
    return phase !== "reference" || r.needsConnectorType !== true || ctx.sources !== null;
  });
  return sortDiagnostics(selected.flatMap((r) => r.check(ctx)));
}

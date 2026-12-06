// contracts §5.4 "4 KB enforcement": build caps and the reduction ladder, shared by all four kinds.
import { MiravizError, SUMMARY_MAX_BYTES, canonicalJson, type ShapeSummary } from "@miraviz/core";

export interface Caps {
  file: number;
  source: number;
  query: number;
  name: number;
  unit: number;
  labelName: number;
  sampleChars: number;
  sampleItems: number; // 0 drops every `sample`
  labels: number;
  hints: number;
  /** Used by LG2 / TR2 / PR2; carried here so the ladder is written once. */
  templateChars: number;
  templates: number;
  services: number;
  topSelf: number;
  frameChars: number;
}

export const INITIAL_CAPS: Readonly<Caps> = Object.freeze({
  file: 200,
  source: 48,
  query: 500,
  name: 200,
  unit: 32,
  labelName: 64,
  sampleChars: 40,
  sampleItems: 3,
  labels: 20,
  hints: 5,
  templateChars: 120,
  templates: 10,
  services: 20,
  topSelf: 10,
  frameChars: 120,
});

const STRING_CAPS = [
  "file",
  "source",
  "query",
  "name",
  "unit",
  "labelName",
  "sampleChars",
  "templateChars",
  "frameChars",
] as const;
const LIST_CAPS = ["sampleItems", "labels", "hints", "templates", "services", "topSelf"] as const;

/** The ladder, steps (1)-(8). */
const STEPS: Array<(c: Caps) => void> = [
  (c) => (c.sampleItems = Math.min(c.sampleItems, 1)),
  (c) => (c.sampleItems = 0),
  (c) => (c.templateChars = Math.min(c.templateChars, 60)),
  (c) => (c.labels = Math.min(c.labels, 10)),
  (c) => (c.services = Math.min(c.services, 10)),
  (c) => (c.hints = Math.min(c.hints, 2)),
  (c) => (c.query = Math.min(c.query, 120)),
  (c) => {
    c.templates = Math.min(c.templates, 5);
    c.topSelf = Math.min(c.topSelf, 5);
  },
];

/** Step (9): halve every string cap (minimum 8) and every list cap (minimum 0). */
function halve(c: Caps): void {
  for (const k of STRING_CAPS) c[k] = Math.max(8, Math.floor(c[k] / 2));
  for (const k of LIST_CAPS) c[k] = Math.floor(c[k] / 2);
}

export const byteLength = (s: string): number => new TextEncoder().encode(s).length;

/**
 * Builds with the initial caps, then applies the ladder until the UTF-8 length of the canonical JSON fits.
 * The budget is SUMMARY_MAX_BYTES - 1 so that `--json` stdout (canonical JSON plus "\n") is also <= 4096 bytes.
 */
export function fit(build: (caps: Readonly<Caps>) => ShapeSummary): ShapeSummary {
  const budget = SUMMARY_MAX_BYTES - 1;
  const caps: Caps = { ...INITIAL_CAPS };
  let out = build(caps);
  for (const step of STEPS) {
    if (byteLength(canonicalJson(out)) <= budget) return out;
    step(caps);
    out = build(caps);
  }
  // With every list at 0 and every string at 8 chars the summary is a few hundred bytes: ~10 halvings suffice.
  for (let i = 0; i < 10; i++) {
    if (byteLength(canonicalJson(out)) <= budget) return out;
    halve(caps);
    out = build(caps);
  }
  if (byteLength(canonicalJson(out)) <= budget) return out;
  throw new MiravizError("E_INTERNAL", "summary does not fit in 4 KB");
}

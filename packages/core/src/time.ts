// contracts §3.1, §3.3, §11: duration and time-expression parsing, automatic step.
import { MiravizError } from "./errors.js";

const DURATION = /^([1-9][0-9]{0,8})(ms|s|m|h|d|w)$/;
const ISO =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:\d{2})$/;
const UNIT_MS: Record<string, number> = {
  ms: 1,
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
};
const MAX_DURATION_MS = 3650 * 86_400_000;
const MAX_TIME_MS = 4102444800000;

function bad(detail: string): MiravizError {
  return new MiravizError("E_TIME", detail);
}

/** Duration → milliseconds. Throws E_TIME on a bad pattern or more than 3650 d. */
export function parseDuration(d: string): number {
  const m = DURATION.exec(d);
  if (!m) throw bad(`invalid duration "${d}"`);
  const ms = Number(m[1]) * (UNIT_MS[m[2] as string] as number);
  if (ms > MAX_DURATION_MS) throw bad(`duration "${d}" is longer than 3650 d`);
  return ms;
}

function parseIso(t: string): number {
  const m = ISO.exec(t);
  if (!m) throw bad(`invalid time "${t}"`);
  const [y, mo, d, h, mi] = [m[1], m[2], m[3], m[4], m[5]].map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  const s = m[6] === undefined ? 0 : Number(m[6]);
  const ms = m[7] === undefined ? 0 : Number(m[7].padEnd(3, "0").slice(0, 3));
  const dt = new Date(0);
  dt.setUTCFullYear(y, mo - 1, d);
  dt.setUTCHours(h, mi, s, ms);
  const real =
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === mo - 1 &&
    dt.getUTCDate() === d &&
    dt.getUTCHours() === h &&
    dt.getUTCMinutes() === mi &&
    dt.getUTCSeconds() === s;
  if (!real) throw bad(`"${t}" is not a real calendar date and time`);
  let offset = 0;
  const z = m[8] as string;
  if (z !== "Z") {
    const oh = Number(z.slice(1, 3));
    const om = Number(z.slice(4, 6));
    if (oh > 23 || om > 59) throw bad(`invalid zone offset in "${t}"`);
    offset = (oh * 60 + om) * 60_000 * (z[0] === "-" ? -1 : 1);
  }
  return dt.getTime() - offset;
}

/** TimeExpr (`now`, `now-<Duration>`, IsoTime) → epoch ms in [0, 4102444800000]. A relative expression with
 *  `nowMs === null` throws (render paths never read the clock). Throws E_TIME. */
export function parseTimeExpr(t: string, nowMs: number | null): number {
  let ms: number;
  if (t === "now" || t.startsWith("now-")) {
    if (nowMs === null) throw bad(`relative time "${t}" needs a clock`);
    ms = t === "now" ? nowMs : nowMs - parseDuration(t.slice(4));
  } else {
    ms = parseIso(t);
  }
  if (!Number.isFinite(ms) || ms < 0 || ms > MAX_TIME_MS) {
    throw bad(`time "${t}" is outside 1970..2100`);
  }
  return ms;
}

const STEPS = [
  1000, 2000, 5000, 10_000, 15_000, 30_000, 60_000, 120_000, 300_000, 600_000, 900_000, 1_800_000,
  3_600_000, 7_200_000, 10_800_000, 21_600_000, 43_200_000, 86_400_000, 172_800_000, 604_800_000,
];

/** Smallest nice step ≥ rangeMs/target, capped at 7d (§3.3). */
export function autoStep(rangeMs: number, target: number): number {
  const raw = rangeMs / target;
  return STEPS.find((s) => s >= raw) ?? 604_800_000;
}

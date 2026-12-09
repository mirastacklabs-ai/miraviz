// contracts §1.3, §2, §5.4, §5.8: shared constants.
import type { DiscoverKind } from "./contracts/connectors.js";
import type { FetchLimits } from "./contracts/model.js";
import type { ConnectorType } from "./contracts/spec.js";

/** Fetch limits (plan §5.3). */
export const DEFAULT_LIMITS: Readonly<FetchLimits> = Object.freeze({
  maxSeries: 500,
  maxPointsPerSeries: 11000,
  maxLogLines: 100000,
  maxSpansPerTrace: 10000,
  maxTracesPerSearch: 100,
  timeoutMs: 30000,
  maxResponseBytes: 104857600,
  maxConcurrency: 4,
});

/** D-13: files raise only maxPointsPerSeries (200000); every other field equals DEFAULT_LIMITS.
 *  timeoutMs, maxResponseBytes and maxConcurrency do not apply to files. */
export const FILE_LIMITS: Readonly<FetchLimits> = Object.freeze({
  ...DEFAULT_LIMITS,
  maxPointsPerSeries: 200000,
});

/** 500 MiB (plan §5.1). */
export const MAX_FILE_BYTES = 524288000 as const;
/** Date's range in ms: the bound for any timestamp read from a file or snapshot. */
export const MAX_MS = 8.64e15 as const;
/** Render-time downsampling still applies to file data. */
export const LTTB_MAX_POINTS = 2000 as const;
/** Profile summary cap: UTF-8 bytes of canonical JSON (§5.4). */
export const SUMMARY_MAX_BYTES = 4096 as const;

/** D-11. */
export const SNAPSHOT_LOG_TABLE_MAX_ROWS = 10000 as const;
export const SNAPSHOT_LOG_MESSAGE_MAX = 500 as const;
/** D-75: budget for the log table's page-escaped JSON in a snapshot (keeps the M6 page under 3 MB). */
export const SNAPSHOT_LOG_TABLE_MAX_PAGE_BYTES = 2621440 as const;
/** 16 MiB of canonical TableData JSON per live response. */
export const LIVE_LOG_TABLE_MAX_BYTES = 16777216 as const;

export const CSP_SNAPSHOT =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
/** The snapshot CSP plus `connect-src 'self'` and nothing else (plan §10.4, A2-Q07, D-158). */
export const CSP_LIVE = `${CSP_SNAPSHOT}; connect-src 'self'` as const;

/** `sources discover` (D-168, contracts §5.2.4): names returned per call by default, and the most `--limit` allows. */
export const DISCOVER_DEFAULT_LIMIT = 500 as const;
export const DISCOVER_MAX_LIMIT = 1000 as const;
/** UTF-8 bytes per returned name; a longer name is cut (code-point safe) and ends with "…". */
export const DISCOVER_NAME_MAX_BYTES = 256 as const;
/** Per-request body ceiling for discovery (min with the source's maxResponseBytes). */
export const DISCOVER_MAX_RESPONSE_BYTES = 8388608 as const;
/** A discovery (at most two requests: Jaeger API detection + the list) must finish within this many timeoutMs. */
export const DISCOVER_DEADLINE_FACTOR = 2 as const;
/** Kinds each connector type can discover; the first is the default. */
export const DISCOVER_KINDS: Readonly<Record<ConnectorType, readonly DiscoverKind[]>> =
  Object.freeze({
    prometheus: Object.freeze(["metrics", "labels", "label-values"]),
    loki: Object.freeze(["labels", "label-values"]),
    victorialogs: Object.freeze(["labels", "label-values", "logs"]),
    elasticsearch: Object.freeze(["labels", "logs"]),
    jaeger: Object.freeze(["services", "operations"]),
    tempo: Object.freeze(["services", "operations", "labels", "label-values"]),
    zipkin: Object.freeze(["services", "operations"]),
    pyroscope: Object.freeze(["profile-types", "labels", "label-values"]),
    "pprof-http": Object.freeze(["profile-types"]),
  } satisfies Record<ConnectorType, readonly DiscoverKind[]>);

/** Deepest stack kept from any profile format (frames). A deeper stack is cut to its root-most frames and flagged
 *  with `STACK_DEPTH_TRUNCATION` (plan §5.3, D-115). */
export const MAX_STACK_DEPTH = 100_000;

/** Frame budget of one profile: every kept (distinct) sample costs its kept stack length plus SAMPLE_FRAME_COST
 *  (after inlined-line expansion). A new sample past the budget is dropped and flagged with `maxStackDepth`; later
 *  samples only merge into kept ones (D-115). */
export const MAX_TOTAL_FRAMES = 2_000_000;

/** Fixed budget charge per kept sample, for the per-sample overhead (object, array) beyond its frames (D-115). */
export const SAMPLE_FRAME_COST = 8;

/** Longest frame name kept, in code points. A longer name keeps its first MAX_FRAME_NAME code points plus "…" and
 *  flags `maxFrameNameLength` (D-115). */
export const MAX_FRAME_NAME = 1024;

/** Longest frame name in a version-2 profile snapshot, in UTF-16 units: MAX_FRAME_NAME astral code points plus "…" (D-184). */
export const SNAPSHOT_MAX_NAME_UNITS = 2 * MAX_FRAME_NAME + 1;

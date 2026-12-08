// contracts §1.3, §2, §5.4, §5.8: shared constants.
import type { FetchLimits } from "./contracts/model.js";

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

import { describe, expect, it } from "vitest";
import {
  CSP_LIVE,
  CSP_SNAPSHOT,
  DEFAULT_LIMITS,
  FILE_LIMITS,
  LIVE_LOG_TABLE_MAX_BYTES,
  LTTB_MAX_POINTS,
  MAX_FILE_BYTES,
  SNAPSHOT_LOG_MESSAGE_MAX,
  SNAPSHOT_LOG_TABLE_MAX_ROWS,
  SUMMARY_MAX_BYTES,
} from "../src/index.js";

describe("constants", () => {
  it("DEFAULT_LIMITS are the fetch limits", () => {
    expect(DEFAULT_LIMITS).toEqual({
      maxSeries: 500,
      maxPointsPerSeries: 11000,
      maxLogLines: 100000,
      maxSpansPerTrace: 10000,
      maxTracesPerSearch: 100,
      timeoutMs: 30000,
      maxResponseBytes: 104857600,
      maxConcurrency: 4,
    });
    expect(Object.isFrozen(DEFAULT_LIMITS)).toBe(true);
  });
  it("FILE_LIMITS raise only maxPointsPerSeries (D-13)", () => {
    expect(FILE_LIMITS).toEqual({ ...DEFAULT_LIMITS, maxPointsPerSeries: 200000 });
    expect(Object.isFrozen(FILE_LIMITS)).toBe(true);
  });
  it("has the documented numeric caps", () => {
    expect(MAX_FILE_BYTES).toBe(500 * 1024 * 1024);
    expect(SUMMARY_MAX_BYTES).toBe(4096);
    expect(SNAPSHOT_LOG_TABLE_MAX_ROWS).toBe(10000);
    expect(SNAPSHOT_LOG_MESSAGE_MAX).toBe(500);
    expect(LIVE_LOG_TABLE_MAX_BYTES).toBe(16 * 1024 * 1024);
    expect(LTTB_MAX_POINTS).toBe(2000);
  });
  it("has the exact CSP strings", () => {
    expect(CSP_SNAPSHOT).toBe(
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
    );
    expect(CSP_LIVE).toBe(`${CSP_SNAPSHOT}; connect-src 'self'`);
  });
});

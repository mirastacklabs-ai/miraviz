// contracts §5.6 (validator and diagnostics) and §8 (error code registry types).
import type { Spec } from "./spec.js";
import type { SourcesConfig } from "./sources.js";
import type { FetchErrorCode } from "./connectors.js";
import type { Kind, Provenance } from "./model.js";
import type { ShapeSummary } from "./summaries.js";
import type { TransformOutcome } from "./transforms.js";

export type ErrorCode =
  // plan §9
  | "E_COUNTER_NO_RATE"
  | "E_HIST_RAW_BUCKETS"
  | "E_TOO_MANY_SERIES"
  | "E_INTENT_CHART_MISMATCH"
  | "E_SIGNAL_CHART_MISMATCH"
  | "E_UNKNOWN_LABEL"
  | "E_UNIT_MIX"
  | "E_SOURCE_UNKNOWN"
  | "E_QUERY_SHAPE"
  | "E_NO_SNAPSHOT"
  // added by A2
  | "E_SPEC_PARSE"
  | "E_SCHEMA"
  | "E_UNKNOWN_FIELD"
  | "E_DUPLICATE_ID"
  | "E_UNKNOWN_DATA_REF"
  | "E_TIME"
  | "E_TRANSFORM_KIND"
  | "E_SOURCE_TYPE"
  | "E_USAGE"
  | "E_PATH"
  | "E_FILE_NOT_FOUND"
  | "E_FILE_EXISTS"
  | "E_FILE_TOO_LARGE"
  | "E_FORMAT_UNKNOWN"
  | "E_PARSE"
  | "E_SOURCES_CONFIG"
  | "E_OUTPUT_TOO_LARGE"
  | "E_INTERNAL";
export type WarningCode =
  | "W_LOG_SCALE"
  | "W_GAPS"
  | "W_STACKED_GAUGE"
  | "W_TRUNCATED"
  | "W_STALE_SNAPSHOT"
  | "W_SNAPSHOTS_NOT_IGNORED";
/** Live API only (§10). */
export type ServerErrorCode = "E_TOKEN" | "E_HOST" | "E_REQUEST" | "E_NOT_FOUND";

export type Severity = "error" | "warning";
export type DiagnosticCode = ErrorCode | WarningCode | FetchErrorCode | ServerErrorCode;

export interface Diagnostic {
  code: DiagnosticCode;
  severity: Severity;
  /** RFC 6901 JSON pointer into `file` ("" = whole document). */
  pointer: string;
  message: string;
  suggestion?: string;
  file?: string;
}

export interface CodeInfo {
  code: DiagnosticCode;
  severity: Severity;
  exit: 0 | 1 | 2 | 3 | 4 | null;
  http: number | null;
  message: string;
  suggestion?: string;
}

export type EntryState =
  | {
      status: "loaded";
      kind: Kind;
      provenance: Provenance;
      summary: ShapeSummary;
      snapshotFile?: string;
    }
  | { status: "not-fetched" }
  | { status: "failed"; diagnostics: Diagnostic[] };

export interface PanelInputState {
  dataId: string;
  outcome: TransformOutcome | null;
}
export interface PanelState {
  panelIndex: number;
  inputs: PanelInputState[];
}

export interface RuleContext {
  spec: Spec;
  specFile: string;
  sources: SourcesConfig | null;
  entries: Readonly<Record<string, EntryState>>;
  panels: readonly PanelState[];
}
export interface Rule {
  readonly id: string;
  readonly codes: readonly DiagnosticCode[];
  readonly phase: "reference" | "semantic";
  readonly needsConnectorType?: boolean;
  check(ctx: RuleContext): Diagnostic[];
}

export interface ValidateResult {
  valid: boolean;
  errorCount: number;
  warningCount: number;
  diagnostics: Diagnostic[];
  truncated: boolean;
}

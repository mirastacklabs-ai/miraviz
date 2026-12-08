// @miraviz/connectors public API (contracts §1.1, §5.2): exactly CONNECTORS, createConnectorRuntime, loadEnv,
// resolveSource and (D-168, §5.2.4) discoverSource / checkDiscoverRequest, plus the core connector types. Everything else (shared HTTP client, URL builder, env-file parser,
// error construction, effective limits, denied headers) is internal: connectors in this package import it from the
// module files directly, and tests do the same.
export { CONNECTORS } from "./registry.js";
export { createConnectorRuntime, type RuntimeOptions } from "./runtime.js";
export { loadEnv } from "./env.js";
export { resolveSource } from "./source.js";
export { checkDiscoverRequest, discoverSource } from "./discover.js";
export type {
  Connector,
  ConnectorRequest,
  ConnectorResult,
  ConnectorRuntime,
  ConnectorType,
  DiscoverKind,
  DiscoverRequest,
  DiscoverResult,
  FetchError,
  FetchErrorCode,
  FetchLimits,
  HttpClient,
  ProbeResult,
  ResolvedSource,
  SourceDef,
  SourcesConfig,
} from "@miraviz/core";

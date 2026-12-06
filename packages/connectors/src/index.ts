// @miraviz/connectors public API (contracts §1.1, §5.2).
export { CONNECTORS } from "./registry.js";
export { createConnectorRuntime, effectiveLimits, type RuntimeOptions } from "./runtime.js";
export { loadEnv, parseEnvFile } from "./env.js";
export { resolveSource, DENIED_HEADERS } from "./source.js";
export { createSharedHttp, buildUrl, type SharedHttp } from "./http.js";
// For connector implementations (MT6, PR4, TR4, LG4): error construction and adapter-error wrapping.
export { backendError, backendMessage, fetchError, wrapAdapterError } from "./errors.js";

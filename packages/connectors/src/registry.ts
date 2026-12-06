// contracts §5.2: the CONNECTORS registry. It starts empty; each protocol task adds exactly one line below.
//
//   MT6 (prometheus):   import { prometheusConnector } from "./prometheus.js";  then  prometheus: prometheusConnector,
//   PR4 (pyroscope, pprof-http), TR4 (jaeger, tempo, zipkin), LG4 (loki, victorialogs, elasticsearch): same pattern.
import type { Connector, ConnectorType } from "@miraviz/core";

const entries: Partial<Record<ConnectorType, Connector>> = {
  // One line per connector type, e.g.:  prometheus: prometheusConnector,
};

/** Typed as total per the contract; a type with no connector yet is simply absent (the runtime reports it as F_QUERY). */
export const CONNECTORS: Readonly<Record<ConnectorType, Connector>> = Object.freeze(
  entries,
) as Readonly<Record<ConnectorType, Connector>>;

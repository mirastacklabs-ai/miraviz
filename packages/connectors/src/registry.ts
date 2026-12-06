// contracts §5.2: the CONNECTORS registry. It starts empty; each protocol task adds exactly one line below.
//
//   MT6 (prometheus):   import { prometheusConnector } from "./prometheus.js";  then  prometheus: prometheusConnector,
//   PR4 (pyroscope, pprof-http), TR4 (jaeger, tempo, zipkin), LG4 (loki, victorialogs, elasticsearch): same pattern.
import type { Connector, ConnectorType } from "@miraviz/core";
import { elasticsearchConnector } from "./elasticsearch.js";
import { jaegerConnector } from "./jaeger.js";
import { lokiConnector } from "./loki.js";
import { prometheusConnector } from "./prometheus.js";
import { tempoConnector } from "./tempo.js";
import { victorialogsConnector } from "./victorialogs.js";
import { zipkinConnector } from "./zipkin.js";

const entries: Partial<Record<ConnectorType, Connector>> = {
  // One line per connector type.
  prometheus: prometheusConnector,
  loki: lokiConnector,
  victorialogs: victorialogsConnector,
  elasticsearch: elasticsearchConnector,
  jaeger: jaegerConnector,
  tempo: tempoConnector,
  zipkin: zipkinConnector,
};

/** Partial while connectors are missing, so direct indexing yields `Connector | undefined` and cannot crash silently.
 *  The runtime reports a type with no connector as F_QUERY ("no connector for type ..."). Once every type is
 *  registered this becomes `Readonly<Record<ConnectorType, Connector>>` (contracts §5.2). */
export const CONNECTORS: Readonly<Partial<Record<ConnectorType, Connector>>> =
  Object.freeze(entries);

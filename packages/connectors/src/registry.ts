// contracts §5.2: the CONNECTORS registry, one line per connector type (all nine are registered).
import type { Connector, ConnectorType } from "@miraviz/core";
import { elasticsearchConnector } from "./elasticsearch.js";
import { jaegerConnector } from "./jaeger.js";
import { lokiConnector } from "./loki.js";
import { pprofHttpConnector } from "./pprof-http.js";
import { prometheusConnector } from "./prometheus.js";
import { pyroscopeConnector } from "./pyroscope.js";
import { tempoConnector } from "./tempo.js";
import { victorialogsConnector } from "./victorialogs.js";
import { zipkinConnector } from "./zipkin.js";

const entries: Record<ConnectorType, Connector> = {
  // One line per connector type.
  prometheus: prometheusConnector,
  loki: lokiConnector,
  victorialogs: victorialogsConnector,
  elasticsearch: elasticsearchConnector,
  jaeger: jaegerConnector,
  tempo: tempoConnector,
  zipkin: zipkinConnector,
  pyroscope: pyroscopeConnector,
  "pprof-http": pprofHttpConnector,
};

/** Every ConnectorType is registered (contracts §5.2). The runtime still reports a type with no connector (a test
 *  seam can pass a partial registry) as F_QUERY ("no connector for type ..."). */
export const CONNECTORS: Readonly<Record<ConnectorType, Connector>> = Object.freeze(entries);

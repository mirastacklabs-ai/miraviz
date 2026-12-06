// Seeds Loki, VictoriaLogs, Elasticsearch (9.x, 8.x) and OpenSearch (3.x, 2.x) with the same 20k lines.
// Backends that are not reachable (profile not running) are skipped.
import { buildLogs, http } from "./common.mjs";

const lines = buildLogs();
const INDEX = "miraviz-logs";
const targets = {
  loki: process.env.LOKI_URL || "http://loki:3100",
  vlogs: process.env.VLOGS_URL || "http://victorialogs:9428",
  es9: process.env.ES9_URL || "http://elasticsearch:9200",
  os3: process.env.OS3_URL || "http://opensearch:9200",
  es8: process.env.ES8_URL || "http://elasticsearch8:9200",
  os2: process.env.OS2_URL || "http://opensearch2:9200",
};

async function up(url, path) {
  try {
    const r = await http("GET", url + path, { expect: "any" });
    return r.status < 500;
  } catch {
    return false;
  }
}
const chunks = (arr, n) =>
  Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

async function loki(url) {
  // one stream per (service, level); entries sorted ascending; ns timestamps.
  const streams = new Map();
  for (const l of lines) {
    const key = `${l.service}|${l.level}`;
    if (!streams.has(key))
      streams.set(key, { stream: { service: l.service, level: l.level }, values: [] });
    streams.get(key).values.push([String(BigInt(l.ts) * 1000000n), l.message]);
  }
  const all = [...streams.values()];
  for (const part of chunks(all, 12)) {
    await http("POST", `${url}/loki/api/v1/push`, {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ streams: part }),
    });
  }
}

async function vlogs(url) {
  for (const part of chunks(lines, 5000)) {
    const body = part
      .map((l) =>
        JSON.stringify({
          _time: new Date(l.ts).toISOString(),
          _msg: l.message,
          service: l.service,
          level: l.level,
        }),
      )
      .join("\n");
    await http(
      "POST",
      `${url}/insert/jsonline?_stream_fields=service,level&_time_field=_time&_msg_field=_msg`,
      {
        body,
      },
    );
  }
}

async function bulk(url) {
  await http("DELETE", `${url}/${INDEX}`, { expect: "any" });
  await http("PUT", `${url}/${INDEX}`, {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      settings: { number_of_shards: 1, number_of_replicas: 0 },
      mappings: {
        properties: {
          "@timestamp": { type: "date" },
          service: { type: "keyword" },
          level: { type: "keyword" },
          message: { type: "text" },
        },
      },
    }),
  });
  for (const part of chunks(lines, 5000)) {
    const body =
      part
        .map(
          (l) =>
            `{"index":{"_index":"${INDEX}"}}\n` +
            JSON.stringify({
              "@timestamp": new Date(l.ts).toISOString(),
              service: l.service,
              level: l.level,
              message: l.message,
            }),
        )
        .join("\n") + "\n";
    const r = await http("POST", `${url}/_bulk`, {
      headers: { "Content-Type": "application/x-ndjson" },
      body,
    });
    if (r.json().errors) throw new Error(`bulk errors at ${url}: ${r.text.slice(0, 300)}`);
  }
  await http("POST", `${url}/${INDEX}/_refresh`);
}

const jobs = [
  ["loki", targets.loki, "/ready", loki],
  ["victorialogs", targets.vlogs, "/health", vlogs],
  ["elasticsearch-9", targets.es9, "/", bulk],
  ["opensearch-3", targets.os3, "/", bulk],
  ["elasticsearch-8", targets.es8, "/", bulk],
  ["opensearch-2", targets.os2, "/", bulk],
];
// Every backend of the profile must be reachable: logs = 4, logs-compat = 2.
const profile = process.argv[2] || "logs";
const expected =
  profile === "logs-compat"
    ? ["elasticsearch-8", "opensearch-2"]
    : ["loki", "victorialogs", "elasticsearch-9", "opensearch-3"];
const missing = [];
for (const [name, url, probe, fn] of jobs) {
  if (!expected.includes(name)) continue;
  if (!(await up(url, probe))) {
    missing.push(name);
    continue;
  }
  await fn(url);
  console.log(`logs: ${name} seeded with ${lines.length} lines`);
}
if (missing.length) throw new Error(`FAIL log backends unreachable: ${missing.join(", ")}`);

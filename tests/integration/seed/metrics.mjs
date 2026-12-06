// Seeds Prometheus (remote write) and VictoriaMetrics (/api/v1/import) with identical data.
import { buildMetrics, sampleTs, N_STEPS, http } from "./common.mjs";

const PROM = process.env.PROM_URL || "http://prometheus:9090";
const VM = process.env.VM_URL || "http://victoriametrics:8428";

// --- minimal protobuf + snappy (literal-only block) encoders: no dependencies.
const varint = (n) => {
  let v = BigInt(n);
  const out = [];
  while (v >= 0x80n) {
    out.push(Number(v & 0x7fn) | 0x80);
    v >>= 7n;
  }
  out.push(Number(v));
  return Buffer.from(out);
};
const field = (num, wire, payload) => Buffer.concat([varint((num << 3) | wire), payload]);
const lenDelim = (num, buf) => field(num, 2, Buffer.concat([varint(buf.length), buf]));
const str = (num, s) => lenDelim(num, Buffer.from(s));
const dbl = (v) => {
  const b = Buffer.alloc(8);
  b.writeDoubleLE(v);
  return b;
};

function encodeWriteRequest(series) {
  return Buffer.concat(
    series.map((s) => {
      const labels = Object.entries(s.labels)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, v]) => lenDelim(1, Buffer.concat([str(1, k), str(2, v)])));
      const samples = s.values.map((v, i) =>
        lenDelim(2, Buffer.concat([field(1, 1, dbl(v)), field(2, 0, varint(sampleTs(i)))])),
      );
      return lenDelim(1, Buffer.concat([...labels, ...samples]));
    }),
  );
}

function snappyLiteral(data) {
  const parts = [varint(data.length)];
  for (let off = 0; off < data.length; off += 65536) {
    const chunk = data.subarray(off, off + 65536);
    const n = chunk.length - 1;
    parts.push(Buffer.from([61 << 2, n & 0xff, n >> 8]), chunk);
  }
  return Buffer.concat(parts);
}

const series = buildMetrics();

// Prometheus: remote write, 10 series per request.
for (let i = 0; i < series.length; i += 10) {
  const body = snappyLiteral(encodeWriteRequest(series.slice(i, i + 10)));
  await http("POST", `${PROM}/api/v1/write`, {
    headers: {
      "Content-Type": "application/x-protobuf",
      "Content-Encoding": "snappy",
      "X-Prometheus-Remote-Write-Version": "0.1.0",
    },
    body,
  });
}

// VictoriaMetrics: JSON line import.
const lines = series
  .map((s) =>
    JSON.stringify({
      metric: s.labels,
      values: s.values,
      timestamps: s.values.map((_, i) => sampleTs(i)),
    }),
  )
  .join("\n");
await http("POST", `${VM}/api/v1/import`, { body: lines });
await http("GET", `${VM}/internal/force_flush`, { expect: "any" });

console.log(
  `metrics seeded: ${series.length} series x ${N_STEPS} samples into prometheus + victoriametrics`,
);

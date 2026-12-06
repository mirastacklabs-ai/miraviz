// Pushes 30 identical-shape pprof profiles (one per minute, last 30 min) to Pyroscope via /ingest.
import { ANCHOR_S, PROFILE_APP, PROFILE_COUNT, PROFILE_STACKS } from "./common.mjs";

const PYRO = process.env.PYROSCOPE_URL || "http://pyroscope:4040";
const PERIOD_NS = 10_000_000; // 100 Hz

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
const tag = (num, wire) => varint((num << 3) | wire);
const int = (num, v) => Buffer.concat([tag(num, 0), varint(v)]);
const msg = (num, buf) => Buffer.concat([tag(num, 2), varint(buf.length), buf]);
const packed = (num, vals) => msg(num, Buffer.concat(vals.map(varint)));

/** Build a pprof Profile (sample_type: samples/count + cpu/nanoseconds) from PROFILE_STACKS. */
function buildPprof(timeNanos) {
  const strings = [""];
  const sid = (s) => {
    let i = strings.indexOf(s);
    if (i < 0) i = strings.push(s) - 1;
    return i;
  };
  const fnIds = new Map();
  const fn = (name) => {
    if (!fnIds.has(name)) fnIds.set(name, fnIds.size + 1);
    return fnIds.get(name);
  };
  const parts = [];
  for (const [t, u] of [
    ["samples", "count"],
    ["cpu", "nanoseconds"],
  ])
    parts.push(msg(1, Buffer.concat([int(1, sid(t)), int(2, sid(u))])));
  for (const [frames, count] of PROFILE_STACKS) {
    const leafFirst = [...frames].reverse().map((n) => fn(n)); // location id == function id
    parts.push(
      msg(2, Buffer.concat([packed(1, leafFirst), packed(2, [count, count * PERIOD_NS])])),
    );
  }
  const names = [...fnIds.keys()];
  for (const n of names) {
    const id = fnIds.get(n);
    parts.push(msg(4, Buffer.concat([int(1, id), msg(4, Buffer.concat([int(1, id), int(2, 1)]))])));
  }
  for (const n of names) {
    parts.push(
      msg(
        5,
        Buffer.concat([
          int(1, fnIds.get(n)),
          int(2, sid(n)),
          int(3, sid(n)),
          int(4, sid("main.go")),
        ]),
      ),
    );
  }
  parts.push(int(9, timeNanos), int(10, 10_000_000_000));
  parts.push(
    msg(11, Buffer.concat([int(1, sid("cpu")), int(2, sid("nanoseconds"))])),
    int(12, PERIOD_NS),
  );
  // string_table last: strings are complete now
  for (const s of strings) parts.push(msg(6, Buffer.from(s)));
  return Buffer.concat(parts);
}

for (let k = 0; k < PROFILE_COUNT; k++) {
  const until = ANCHOR_S - (PROFILE_COUNT - 1 - k) * 60; // unix s
  const from = until - 10;
  const q = new URLSearchParams({
    name: `${PROFILE_APP}{env=it}`,
    from: String(from),
    until: String(until),
    format: "pprof",
  });
  const res = await fetch(`${PYRO}/ingest?${q}`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: buildPprof(BigInt(from) * 1_000_000_000n),
  });
  if (!res.ok)
    throw new Error(`FAIL pyroscope ingest ${res.status}: ${(await res.text()).slice(0, 300)}`);
}
console.log(
  `profiles: ${PROFILE_COUNT} pprof profiles pushed to pyroscope as ${PROFILE_APP}{env=it}`,
);

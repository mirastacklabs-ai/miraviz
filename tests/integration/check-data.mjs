// Golden-hash check: the generated datasets for a fixed anchor must never change silently.
// Run: scripts/it.sh check-data (in a container; it.sh fixes IT_ANCHOR). Update GOLDEN deliberately:
//   node check-data.mjs print
import { createHash } from "node:crypto";
import { ANCHOR_S, buildMetrics, buildLogs, buildTraces } from "./seed/common.mjs";

const GOLDEN = {
  anchor: 1796520000,
  metrics: "a3b2d2edbf892584aadf2e5dd179dbeadfa2b2a1f14215863b0db9a701ea5b17",
  logs: "d9c4309efeb7f1efeacee023919b19b20ec3f8d5ee5e84bfe367fe0db0563bba",
  traces: "59aedc8409efa9432d0758419f2a600b8510062cfcf220fc9576692578b26721",
};

const sha = (x) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const got = {
  anchor: ANCHOR_S,
  metrics: sha(buildMetrics()),
  logs: sha(buildLogs()),
  traces: sha(buildTraces()),
};
if (process.argv[2] === "print") {
  console.log(JSON.stringify(got, null, 2));
} else {
  const bad = Object.keys(GOLDEN).filter((k) => GOLDEN[k] !== got[k]);
  if (bad.length) {
    console.error(`FAIL golden mismatch: ${bad.join(", ")}\n${JSON.stringify(got, null, 2)}`);
    process.exit(1);
  }
  console.log("check-data: OK (metrics, logs, traces match golden hashes)");
}

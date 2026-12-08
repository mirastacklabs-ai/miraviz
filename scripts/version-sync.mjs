// C5 (D-159): one release version. The npm package `miraviz` (root package.json, bumped by changesets) is the source of
// truth; the CLI package (its `--version`), the plugin manifest and the marketplace entry must carry the same string.
// `node scripts/version-sync.mjs` checks (exit 1 on a mismatch); `--write` copies the root version to the others.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Every place a version lives: `get` reads it, `set` writes it into the parsed JSON. */
export const TARGETS = [
  {
    file: "package.json",
    get: (j) => j.version,
    set: (j, v) => void (j.version = v),
  },
  {
    file: "packages/cli/package.json",
    get: (j) => j.version,
    set: (j, v) => void (j.version = v),
  },
  {
    file: "plugin/.claude-plugin/plugin.json",
    get: (j) => j.version,
    set: (j, v) => void (j.version = v),
  },
  {
    file: ".claude-plugin/marketplace.json",
    get: (j) => (j.plugins ?? []).find((p) => p.name === "miraviz")?.version,
    set: (j, v) => {
      const p = (j.plugins ?? []).find((x) => x.name === "miraviz");
      if (!p) throw new Error("marketplace.json has no plugin named miraviz");
      p.version = v;
    },
  },
];

const load = (root, file) => JSON.parse(readFileSync(join(root, file), "utf8"));

/** Returns `{ expected, found: [{file, version}], ok }`; the expected version is the root package.json one. */
export function checkVersions(root) {
  const expected = load(root, TARGETS[0].file).version;
  const found = TARGETS.map((t) => ({ file: t.file, version: t.get(load(root, t.file)) }));
  const semver = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
  const ok = semver.test(String(expected)) && found.every((f) => f.version === expected);
  return { expected, found, ok };
}

/** Writes the root version into every other target; returns the files that changed. */
export function writeVersions(root) {
  const expected = load(root, TARGETS[0].file).version;
  const changed = [];
  for (const t of TARGETS.slice(1)) {
    const path = join(root, t.file);
    const raw = readFileSync(path, "utf8");
    const json = JSON.parse(raw);
    if (t.get(json) === expected) continue;
    t.set(json, expected);
    writeFileSync(path, `${JSON.stringify(json, null, 2)}\n`);
    changed.push(t.file);
  }
  return changed;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  if (process.argv.includes("--write")) {
    const changed = writeVersions(root);
    console.log(
      changed.length
        ? `version-sync: updated ${changed.join(", ")}`
        : "version-sync: nothing to do",
    );
  }
  const r = checkVersions(root);
  for (const f of r.found)
    console.log(`${f.version === r.expected ? "ok  " : "FAIL"} ${f.file}: ${f.version}`);
  if (!r.ok) {
    console.error(
      `FAIL version-sync: every version must equal package.json (${r.expected}) and be semver.`,
    );
    process.exit(1);
  }
  console.log(`version-sync OK: ${r.expected}`);
}

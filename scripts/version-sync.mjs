// C5 (D-159, D-166): one release version. The npm package `@mirastacklabs/miraviz` (root package.json, bumped by
// changesets) is the source of truth; the CLI package (its `--version`), the plugin manifest and the marketplace entry
// must carry the same string.
// `node scripts/version-sync.mjs` checks (exit 1 on a mismatch); `--write` copies the root version to the others, replacing
// only the version string so the files keep their formatting. When the built bundle `plugin/bin/miraviz.mjs` is tracked
// (the marketplace release commit, D-162), its `--version` must match too.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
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

/** Replaces exactly the target's version string in the raw text: the one `"version": "..."` whose replacement yields
 *  the parsed JSON with only that version changed. Everything else (formatting, key order) is kept byte for byte. */
function replaceVersion(raw, t, expected) {
  const want = JSON.parse(raw);
  t.set(want, expected);
  for (const m of raw.matchAll(/("version"\s*:\s*)"[^"\\]*"/g)) {
    const next = `${raw.slice(0, m.index)}${m[1]}${JSON.stringify(expected)}${raw.slice(m.index + m[0].length)}`;
    if (isDeepStrictEqual(JSON.parse(next), want)) return next;
  }
  throw new Error(`${t.file}: cannot find its version string to replace`);
}

/** Writes the root version into every other target; returns the files that changed. */
export function writeVersions(root) {
  const expected = load(root, TARGETS[0].file).version;
  const changed = [];
  for (const t of TARGETS.slice(1)) {
    const path = join(root, t.file);
    const raw = readFileSync(path, "utf8");
    if (t.get(JSON.parse(raw)) === expected) continue;
    writeFileSync(path, replaceVersion(raw, t, expected));
    changed.push(t.file);
  }
  return changed;
}

export const BUNDLE = "plugin/bin/miraviz.mjs";

/** True when `file` is tracked by git in `root`; false when it is not or git is unavailable. */
function gitTracked(root, file) {
  const r = spawnSync("git", ["ls-files", "--error-unmatch", "--", file], {
    cwd: root,
    stdio: "ignore",
  });
  return r.status === 0;
}

/** When the bundle is tracked (release commit), its `--version` must equal `expected`. An untracked local build is
 *  skipped (`checked: false`): it is gitignored output, not what a marketplace install gets. */
export function checkBundleVersion(root, expected, { tracked = gitTracked } = {}) {
  if (!tracked(root, BUNDLE) || !existsSync(join(root, BUNDLE)))
    return { checked: false, ok: true };
  const r = spawnSync(process.execPath, [join(root, BUNDLE), "--version"], { encoding: "utf8" });
  const version = (r.stdout ?? "").trim();
  return { checked: true, version, ok: r.status === 0 && version === expected };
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
  const b = checkBundleVersion(root, r.expected);
  if (b.checked) console.log(`${b.ok ? "ok  " : "FAIL"} ${BUNDLE} --version: ${b.version}`);
  else console.log(`skip ${BUNDLE}: not tracked (no release commit)`);
  if (!r.ok || !b.ok) {
    console.error(
      `FAIL version-sync: every version (and a tracked bundle's --version) must equal package.json (${r.expected}) and be semver.`,
    );
    process.exit(1);
  }
  console.log(`version-sync OK: ${r.expected}`);
}

// C5 review Q02 (D-162): copies the examples next to the bundle (`plugin/examples/<name>/`, contracts §9, X1). Only
// git-tracked files are copied, so local leftovers (`.env.local`, `.miraviz/`, `.DS_Store`, scratch files) never reach the
// npm package or the marketplace release commit. Without git (e.g. a worktree mounted in a container), it falls back to
// every regular file. Either way no dotfile or file under a dot-directory is copied.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

const DIR = "examples";
const hidden = (rel) => rel.split("/").some((s) => s.startsWith("."));

/** Paths under `examples/` tracked by git, relative to it; null when git is unavailable or fails. */
function tracked(repoRoot) {
  const r = spawnSync("git", ["ls-files", "-z", "--", DIR], { cwd: repoRoot, encoding: "utf8" });
  if (r.error || r.status !== 0) return null;
  return r.stdout
    .split("\0")
    .filter(Boolean)
    .map((f) => f.slice(DIR.length + 1));
}

function walk(dir, prefix = "") {
  if (!existsSync(dir)) return [];
  const files = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) files.push(...walk(join(dir, e.name), rel));
    else if (e.isFile()) files.push(rel);
  }
  return files;
}

/** The example files to ship, relative to `examples/`, sorted; `mode` says how they were listed. */
export function listExamples(repoRoot, { useGit = true } = {}) {
  const src = join(repoRoot, DIR);
  const fromGit = useGit ? tracked(repoRoot) : null;
  const files = (fromGit ?? walk(src))
    .filter((f) => !hidden(f))
    .filter((f) => existsSync(join(src, f)) && lstatSync(join(src, f)).isFile())
    .sort();
  return { mode: fromGit ? "git" : "walk", files };
}

/** Replaces `dest` with the example files; returns what `listExamples` returned. */
export function copyExamples(repoRoot, dest, opts = {}) {
  const r = listExamples(repoRoot, opts);
  rmSync(dest, { recursive: true, force: true });
  for (const f of r.files) {
    mkdirSync(dirname(join(dest, f)), { recursive: true });
    copyFileSync(join(repoRoot, DIR, f), join(dest, f));
  }
  return r;
}

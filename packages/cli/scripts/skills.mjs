// D3 (D-168, D-176..D-179): installs the visualize and export skills into Claude Code's personal skills directory as
// `miraviz-visualize` and `miraviz-export`. One implementation for the npm `postinstall` (packages/cli/scripts/postinstall.mjs) and
// for `miraviz skills install|uninstall|status` (bundled into the CLI). Plain Node, no dependencies, no network.
//
// Safety (contracts §9 "skills"):
// - writes only inside `<claude-config>/skills/miraviz-*` (plus creating `<claude-config>` and its `skills/` when missing);
// - never follows a symlink: `<claude-config>`, `<claude-config>/skills` and the target are lstat-ed, a symlink is refused;
// - never replaces a directory without the miraviz marker file; a managed copy is replaced by a temp dir and a rename;
// - never removes anything but a managed `miraviz-*` directory.
import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { Buffer } from "node:buffer";
import { isAbsolute, join } from "node:path";

export const MANAGED_BY = "@mirastacklabs/miraviz";
export const MARKER = ".miraviz-managed.json";
export const PREFIX = "miraviz-";
/** Source skill directories under `plugin/skills/`, installed as `miraviz-<name>`. */
export const SKILLS = ["visualize", "export"];
const MAX_FILES = 200;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_MARKER_BYTES = 4096;
const MAX_PLUGINS_JSON_BYTES = 1024 * 1024;

export class SkillsError extends Error {
  /** @param {"E_PATH"|"E_FILE_EXISTS"|"E_INTERNAL"} code */
  constructor(code, message, suggestion) {
    super(message);
    this.code = code;
    this.suggestion = suggestion;
  }
}

const lstatOrNull = (p) => {
  try {
    return lstatSync(p);
  } catch (e) {
    if (e && (e.code === "ENOENT" || e.code === "ENOTDIR")) return null;
    throw e;
  }
};

/** Maps a filesystem error to a problem: permissions are fixable by the user (E_PATH), the rest is internal. */
function ioProblem(e, path) {
  const code = e && typeof e.code === "string" ? e.code : "";
  if (code === "EACCES" || code === "EPERM" || code === "EROFS") {
    return new SkillsError(
      "E_PATH",
      `cannot write "${path}": permission denied (${code})`,
      "fix the permissions of that directory or set CLAUDE_CONFIG_DIR",
    );
  }
  return new SkillsError(
    "E_INTERNAL",
    `cannot write "${path}": ${code || (e && e.message) || String(e)}`,
    "please report this",
  );
}

/**
 * Claude Code's configuration directory: `$CLAUDE_CONFIG_DIR` when set and non-empty, else `<home>/.claude`
 * (D-176). Personal skills live in `<dir>/skills/<name>/SKILL.md`.
 */
export function claudeConfigDir(env, home) {
  const fromEnv = env.CLAUDE_CONFIG_DIR;
  if (fromEnv !== undefined && fromEnv !== "") {
    if (!isAbsolute(fromEnv)) {
      throw new SkillsError(
        "E_PATH",
        `CLAUDE_CONFIG_DIR "${fromEnv}" is not an absolute path`,
        "set CLAUDE_CONFIG_DIR to an absolute path",
      );
    }
    return fromEnv;
  }
  if (typeof home !== "string" || !isAbsolute(home)) {
    throw new SkillsError(
      "E_PATH",
      "the home directory is unknown or not absolute",
      "set HOME (or CLAUDE_CONFIG_DIR) to an absolute path",
    );
  }
  return join(home, ".claude");
}

/** The installed name of a source skill. */
export const installedName = (name) => `${PREFIX}${name}`;

/**
 * The personal copy of a SKILL.md: the frontmatter `name` gets the prefix (the name is the slash command) and links to a
 * sibling skill (`../visualize/`) point at its prefixed directory. Nothing else changes.
 */
export function transformSkill(name, text) {
  const fm = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!fm)
    throw new SkillsError("E_INTERNAL", `skill "${name}" has no frontmatter`, "please report this");
  const head = fm[1].replace(/^name:[ \t]*(\S+)[ \t]*$/m, (_m, n) => `name: ${installedName(n)}`);
  let body = text.slice(fm[0].length);
  for (const s of SKILLS) body = body.split(`](../${s}/`).join(`](../${installedName(s)}/`);
  return `---\n${head}\n---\n${body}`;
}

/** Reads a small regular file without following a symlink; null when absent, not a file, or too large. */
function readSmallFile(p, max) {
  const st = lstatOrNull(p);
  if (!st || !st.isFile() || st.size > max) return null;
  // O_NOFOLLOW (where the platform has it) closes the gap between the lstat and the open.
  const fd = openSync(p, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const fst = fstatSync(fd);
    if (!fst.isFile() || fst.size !== st.size) return null;
    const buf = Buffer.alloc(st.size);
    let off = 0;
    while (off < st.size) {
      const n = readSync(fd, buf, off, st.size - off, off);
      if (n <= 0) break;
      off += n;
    }
    return buf.subarray(0, off).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

/** The marker of a managed copy, or null. */
export function readMarker(dir) {
  try {
    const text = readSmallFile(join(dir, MARKER), MAX_MARKER_BYTES);
    if (text === null) return null;
    const m = JSON.parse(text);
    return m && typeof m === "object" && m.managedBy === MANAGED_BY ? m : null;
  } catch {
    return null;
  }
}

/**
 * True when the miraviz Claude Code plugin is installed with user scope (`<config>/plugins/installed_plugins.json`
 * has a `miraviz@<marketplace>` entry with `scope: "user"`), so its skills load in every project (D-178).
 */
export function pluginInstalled(configDir) {
  try {
    const text = readSmallFile(
      join(configDir, "plugins", "installed_plugins.json"),
      MAX_PLUGINS_JSON_BYTES,
    );
    if (text === null) return false;
    const plugins = JSON.parse(text).plugins;
    if (!plugins || typeof plugins !== "object") return false;
    return Object.keys(plugins).some(
      (k) =>
        k.startsWith("miraviz@") &&
        Array.isArray(plugins[k]) &&
        plugins[k].some((e) => e && e.scope === "user"),
    );
  } catch {
    return false;
  }
}

/** Fails when the config dir or its `skills/` is a symlink or not a directory; `create` makes missing ones. */
function checkParents(configDir, skillsDir, create) {
  for (const p of [configDir, skillsDir]) {
    const st = lstatOrNull(p);
    if (st === null) {
      if (!create) return false;
      try {
        mkdirSync(p, { recursive: p === configDir });
      } catch (e) {
        throw ioProblem(e, p);
      }
      // A recursive mkdir succeeds silently if the path appeared meanwhile (e.g. as a symlink): check again.
      const now = lstatOrNull(p);
      if (now === null || now.isSymbolicLink() || !now.isDirectory()) {
        throw new SkillsError("E_PATH", `"${p}" changed while it was being created`, "try again");
      }
      continue;
    }
    if (st.isSymbolicLink()) {
      throw new SkillsError(
        "E_PATH",
        `"${p}" is a symlink; miraviz does not write through symlinks`,
        "copy the skills by hand (see the install docs) or point CLAUDE_CONFIG_DIR at a real directory",
      );
    }
    if (!st.isDirectory()) {
      throw new SkillsError("E_PATH", `"${p}" is not a directory`, "move it away");
    }
  }
  return true;
}

/** Recursively lists the regular files of a source skill (no symlinks, no dotfiles), sorted. */
function listSource(dir, rel = "", out = []) {
  const entries = readdirSync(join(dir, rel), { withFileTypes: true })
    .map((d) => d.name)
    .sort();
  for (const name of entries) {
    if (name.startsWith(".")) continue;
    const r = rel === "" ? name : `${rel}/${name}`;
    const st = lstatSync(join(dir, r));
    if (st.isDirectory()) listSource(dir, r, out);
    else if (st.isFile()) {
      if (st.size > MAX_FILE_BYTES)
        throw new SkillsError("E_INTERNAL", `"${r}" is too large`, "please report this");
      out.push(r);
    }
    if (out.length > MAX_FILES)
      throw new SkillsError("E_INTERNAL", "too many skill files", "please report this");
  }
  return out;
}

/** The state of each `miraviz-*` skill directory. */
export function skillsStatus({ env, home, version }) {
  const configDir = claudeConfigDir(env, home);
  const dir = join(configDir, "skills");
  const plugin = pluginInstalled(configDir);
  const parentLink = [configDir, dir].some((p) => {
    const st = lstatOrNull(p);
    return st !== null && (st.isSymbolicLink() || !st.isDirectory());
  });
  const skills = SKILLS.map((s) => {
    const name = installedName(s);
    const path = join(dir, name);
    if (parentLink) return { name, path, state: "symlink" };
    const st = lstatOrNull(path);
    if (st === null) return { name, path, state: "missing" };
    if (st.isSymbolicLink()) return { name, path, state: "symlink" };
    const marker = st.isDirectory() ? readMarker(path) : null;
    if (marker === null) return { name, path, state: "unmanaged" };
    const v = typeof marker.version === "string" ? marker.version : "";
    return { name, path, state: v === version ? "installed" : "outdated", version: v };
  });
  return { dir, plugin, skills };
}

/** Copies one source skill into a fresh temp dir inside `skillsDir`, then swaps it in by rename. */
function installOne(srcSkill, s, skillsDir, version) {
  const name = installedName(s);
  const target = join(skillsDir, name);
  const st = lstatOrNull(target);
  if (st !== null) {
    if (st.isSymbolicLink()) {
      throw new SkillsError(
        "E_PATH",
        `"${target}" is a symlink; miraviz does not replace it`,
        "remove it first",
      );
    }
    if (!st.isDirectory() || readMarker(target) === null) {
      throw new SkillsError(
        "E_FILE_EXISTS",
        `"${target}" already exists and was not installed by miraviz`,
        "move it away",
      );
    }
  }
  const files = listSource(srcSkill);
  if (!files.includes("SKILL.md")) {
    throw new SkillsError(
      "E_INTERNAL",
      `skill source "${srcSkill}" has no SKILL.md`,
      "reinstall miraviz",
    );
  }
  let tmp;
  try {
    tmp = mkdtempSync(join(skillsDir, `.${name}.tmp-`));
  } catch (e) {
    throw ioProblem(e, skillsDir);
  }
  try {
    for (const rel of files) {
      const parts = rel.split("/");
      if (parts.length > 1) mkdirSync(join(tmp, ...parts.slice(0, -1)), { recursive: true });
      const data = readFileSync(join(srcSkill, rel));
      const out = rel === "SKILL.md" ? transformSkill(s, data.toString("utf8")) : data;
      writeFileSync(join(tmp, ...parts), out, { flag: "wx" });
    }
    const marker = { managedBy: MANAGED_BY, skill: s, version };
    writeFileSync(join(tmp, MARKER), `${JSON.stringify(marker)}\n`, { flag: "wx" });
    // mkdtemp creates 0700; a skill directory is not secret, so it gets the usual 0755 like its subdirectories.
    chmodSync(tmp, 0o755);
    if (st === null) {
      renameSync(tmp, target);
      return { name, path: target, state: "installed" };
    }
    const old = `${tmp}-old`;
    renameSync(target, old);
    try {
      renameSync(tmp, target);
    } catch (e) {
      renameSync(old, target);
      throw e;
    }
    rmSync(old, { recursive: true, force: true });
    return { name, path: target, state: "updated" };
  } catch (e) {
    rmSync(tmp, { recursive: true, force: true });
    throw e instanceof SkillsError ? e : ioProblem(e, target);
  }
}

/** Refuses root writing into another user's home (e.g. `sudo npm install -g` keeping HOME), which would leave root-owned files. */
function checkOwner(configDir, home, uid) {
  if (uid !== 0) return;
  // Every existing level must be root's: a user-owned parent could swap a child for a symlink under root's feet.
  for (const p of [home, configDir, join(configDir, "skills")]) {
    if (typeof p !== "string" || !isAbsolute(p)) continue;
    const st = lstatOrNull(p);
    if (st !== null && st.uid !== 0) {
      throw new SkillsError(
        "E_PATH",
        `running as root, but "${p}" belongs to another user`,
        "run miraviz skills as that user, without sudo",
      );
    }
  }
}

/**
 * Installs (or updates) every skill. `skipIfPlugin` (the postinstall) does nothing when the plugin is installed.
 * Returns `{ dir, plugin, skipped, skills: [{ name, path, state }], problems: SkillsError[] }`; never throws.
 */
export function installSkills({ src, env, home, version, uid = null, skipIfPlugin = false }) {
  const res = { dir: "", plugin: false, skipped: false, skills: [], problems: [] };
  try {
    const configDir = claudeConfigDir(env, home);
    res.dir = join(configDir, "skills");
    res.plugin = pluginInstalled(configDir);
    if (skipIfPlugin && res.plugin) {
      res.skipped = true;
      return res;
    }
    checkOwner(configDir, home, uid);
    checkParents(configDir, res.dir, true);
    for (const s of SKILLS) {
      try {
        res.skills.push(installOne(join(src, s), s, res.dir, version));
      } catch (e) {
        res.problems.push(
          e instanceof SkillsError ? e : ioProblem(e, join(res.dir, installedName(s))),
        );
      }
    }
  } catch (e) {
    res.problems.push(e instanceof SkillsError ? e : ioProblem(e, res.dir));
  }
  return res;
}

/** Removes the managed `miraviz-*` copies; anything else is left alone. Never throws. */
export function uninstallSkills({ env, home, uid = null }) {
  const res = { dir: "", skills: [], problems: [] };
  try {
    const configDir = claudeConfigDir(env, home);
    res.dir = join(configDir, "skills");
    checkOwner(configDir, home, uid);
    let parentsOk;
    try {
      parentsOk = checkParents(configDir, res.dir, false);
    } catch (e) {
      if (!(e instanceof SkillsError) || e.code !== "E_PATH") throw e;
      for (const s of SKILLS) {
        res.skills.push({
          name: installedName(s),
          path: join(res.dir, installedName(s)),
          state: "symlink",
        });
      }
      return res;
    }
    for (const s of SKILLS) {
      const name = installedName(s);
      const path = join(res.dir, name);
      const st = parentsOk ? lstatOrNull(path) : null;
      if (st === null) res.skills.push({ name, path, state: "missing" });
      else if (st.isSymbolicLink()) res.skills.push({ name, path, state: "symlink" });
      else if (!st.isDirectory() || readMarker(path) === null)
        res.skills.push({ name, path, state: "unmanaged" });
      else {
        try {
          const gone = mkdtempSync(join(res.dir, `.${name}.rm-`));
          rmSync(gone, { recursive: true });
          renameSync(path, gone);
          rmSync(gone, { recursive: true, force: true });
          res.skills.push({ name, path, state: "removed" });
        } catch (e) {
          res.problems.push(ioProblem(e, path));
        }
      }
    }
  } catch (e) {
    res.problems.push(e instanceof SkillsError ? e : ioProblem(e, res.dir));
  }
  return res;
}

/** npm sets `npm_config_global=true` for `npm install -g` (and `npm_config_location=global` for `--location=global`). */
export const isGlobalInstall = (env) =>
  env.npm_config_global === "true" || env.npm_config_location === "global";

/**
 * True when the package sits directly in a global `node_modules` (`<prefix>/lib/node_modules/@mirastacklabs/miraviz`),
 * not as a dependency of another globally installed package (npm sets `npm_config_global` for those too).
 */
export const isTopLevelPackage = (pkgRoot) =>
  pkgRoot.split(/[\\/]/).filter((s) => s === "node_modules").length <= 1;

/** CI is set (and not "false"/"0") on CI runners. */
export const isCI = (env) =>
  env.CI !== undefined && env.CI !== "" && env.CI !== "false" && env.CI !== "0";

const FIX = "miraviz skills install";
const NPX_FIX = "npx @mirastacklabs/miraviz skills install";

/** One line for a terminal: control characters (newlines, escapes) become "?", at most 1000 characters. */
export function oneLine(s) {
  let out = "";
  for (const ch of String(s)) {
    const c = ch.codePointAt(0) ?? 0;
    out += c < 0x20 || (c >= 0x7f && c <= 0x9f) ? "?" : ch;
  }
  return out.length > 1000 ? `${out.slice(0, 999)}…` : out;
}

/**
 * The npm `postinstall` (D-177): one line of output, always exit 0. Installs only for a global install of this package
 * itself, not under CI, not with MIRAVIZ_SKIP_SKILLS=1, and not when the miraviz plugin is installed (D-178).
 */
export function runPostinstall({ env, home, pkgRoot, uid = null, log }) {
  const say = (line) => log(oneLine(line));
  try {
    // The development checkout (pnpm install in the repo) has the workspace file; the npm package does not.
    if (existsSync(join(pkgRoot, "pnpm-workspace.yaml"))) return 0;
    if (env.MIRAVIZ_SKIP_SKILLS === "1") {
      say(
        `miraviz: MIRAVIZ_SKIP_SKILLS=1, Claude Code skills not installed (run \`${FIX}\` to add them).`,
      );
      return 0;
    }
    if (!isGlobalInstall(env) || !isTopLevelPackage(pkgRoot)) {
      say(
        `miraviz: not a global install, Claude Code skills not installed (run \`${NPX_FIX}\` to add them).`,
      );
      return 0;
    }
    if (isCI(env)) {
      say(`miraviz: CI detected, Claude Code skills not installed (run \`${FIX}\` to add them).`);
      return 0;
    }
    const version = JSON.parse(readFileSync(join(pkgRoot, "package.json"), "utf8")).version;
    const r = installSkills({
      src: join(pkgRoot, "plugin", "skills"),
      env,
      home,
      version,
      uid,
      skipIfPlugin: true,
    });
    if (r.skipped) {
      say(
        `miraviz: the miraviz Claude Code plugin is installed and provides the skills; npm copies not added (\`${FIX}\` adds them anyway).`,
      );
    } else if (r.problems.length > 0) {
      const p = r.problems[0];
      const what = r.skills.length > 0 ? "partly installed" : "not installed";
      say(
        `miraviz: warning: Claude Code skills ${what}: ${p.message}; ${p.suggestion}, then run \`${FIX}\`.`,
      );
    } else {
      say(`miraviz: Claude Code skills installed: /miraviz-visualize, /miraviz-export (${r.dir}).`);
    }
  } catch (e) {
    const msg = e && e.message ? e.message : String(e);
    say(
      `miraviz: warning: Claude Code skills not installed: ${msg}; fix the cause, then run \`${FIX}\`.`,
    );
  }
  return 0;
}

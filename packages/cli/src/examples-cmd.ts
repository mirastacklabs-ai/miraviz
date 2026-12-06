// contracts §9: `miraviz examples list | show <name> | copy <name> [--json]`. Examples ship read-only in
// `plugin/examples/<name>/` next to the CLI bundle (exempt from the cwd read rule). Never touches the network.
import { existsSync } from "node:fs";
import { lstat, mkdir, open, readFile, readdir, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MiravizError, canonicalJson, sanitizeText, type Spec } from "@miraviz/core";
import { OUT_CAP, bytes, failFrom, usage, type Deps, type Io } from "./sources-cmd.js";

export const EXAMPLES_USAGE = "examples list | show <name> | copy <name> [--json]";

const ID_RE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const SPEC_NAME = "spec.miraviz.json";
const SPEC_MAX_BYTES = 262144;
const MAX_FILES = 64;
const FILE_MAX = 5 * 1024 * 1024;
const MAX_DEPTH = 3;

/** The bundle sits in `plugin/bin`, the examples in `plugin/examples`; from source they are in `<repo>/examples`. */
export function defaultExamplesDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  // From source (packages/cli/src) the examples are at the repo root; a bundle never looks outside its plugin.
  const fromSource = basename(here) === "src" && basename(dirname(dirname(here))) === "packages";
  const src = resolve(here, "../../../examples");
  return fromSource && existsSync(src) ? src : resolve(here, "../examples");
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

type Kind = "metric" | "log" | "trace" | "profile";
const kindOf = (intent: string): Kind =>
  intent.startsWith("log-")
    ? "log"
    : intent.startsWith("trace-")
      ? "trace"
      : intent.startsWith("flame")
        ? "profile"
        : "metric";

interface Row {
  name: string;
  title: string;
  kind: Kind;
  intent: string;
  chart: string;
}

const internal = (detail: string): MiravizError =>
  new MiravizError("E_INTERNAL", `bundled examples: ${detail}`);

async function readSpec(dir: string, name: string): Promise<Spec> {
  const file = join(dir, name, SPEC_NAME);
  const st = await lstat(file).catch(() => null);
  if (st === null || !st.isFile() || st.size > SPEC_MAX_BYTES) throw internal(`${name} is broken`);
  try {
    return JSON.parse(await readFile(file, "utf8")) as Spec;
  } catch {
    throw internal(`${name} is not valid JSON`);
  }
}

async function names(dir: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    throw new MiravizError("E_INTERNAL", "bundled examples directory is missing", {
      suggestion: "rebuild the plugin: scripts/dev.sh build",
    });
  }
  return entries
    .filter((e) => e.isDirectory() && ID_RE.test(e.name) && e.name.length <= 48)
    .map((e) => e.name)
    .sort(cmp);
}

/** Relative POSIX paths of the regular files of one example (no symlinks), sorted, depth- and count-capped. */
async function filesOf(dir: string, rel = "", depth = 0): Promise<string[]> {
  const out: string[] = [];
  const entries = await readdir(join(dir, rel), { withFileTypes: true });
  for (const e of entries.sort((a, b) => cmp(a.name, b.name))) {
    const r = rel === "" ? e.name : `${rel}/${e.name}`;
    if (e.isFile()) out.push(r);
    else if (e.isDirectory() && depth < MAX_DEPTH) out.push(...(await filesOf(dir, r, depth + 1)));
    if (out.length > MAX_FILES) throw internal("too many files in an example");
  }
  return out.sort(cmp);
}

async function lookup(dir: string, name: string): Promise<string> {
  if (!ID_RE.test(name) || name.length > 48) {
    throw new MiravizError("E_USAGE", "an example name is lower-case kebab-case, 1-48 chars", {
      suggestion: "run miraviz examples list",
    });
  }
  if (!(await names(dir)).includes(name)) {
    throw new MiravizError("E_FILE_NOT_FOUND", `example "${name}" not found`, {
      suggestion: "run miraviz examples list",
    });
  }
  return name;
}

/** Cuts `items` from the end until the document fits the 16 KiB cap. */
function capped<T>(items: T[], doc: (kept: T[], truncated: boolean) => string): string {
  let kept = items;
  while (kept.length > 0 && bytes(doc(kept, kept.length < items.length)) > OUT_CAP) {
    kept = kept.slice(0, -1);
  }
  return doc(kept, kept.length < items.length);
}

async function list(io: Io, json: boolean, dir: string): Promise<number> {
  const rows: Row[] = [];
  for (const name of await names(dir)) {
    const spec = await readSpec(dir, name);
    const p = spec.panels[0];
    if (p === undefined) throw internal(`${name} has no panel`);
    rows.push({
      name,
      title: sanitizeText(spec.title, 120),
      kind: kindOf(p.intent),
      intent: p.intent,
      chart: p.chart,
    });
  }
  if (json) {
    io.out(
      capped(
        rows,
        (r, t) =>
          `${canonicalJson({ ok: true, examples: r, ...(t ? { truncated: true } : {}) })}\n`,
      ),
    );
  } else {
    io.out(
      capped(
        rows.map((r) => `${r.name}  ${r.kind}  ${r.intent}/${r.chart}  ${r.title}\n`),
        (l, t) => l.join("") + (t ? "truncated: true\n" : ""),
      ),
    );
  }
  return 0;
}

async function show(io: Io, json: boolean, dir: string, name: string): Promise<number> {
  await lookup(dir, name);
  const spec = await readSpec(dir, name);
  const files = await filesOf(join(dir, name));
  const head = {
    name,
    title: sanitizeText(spec.title, 120),
    description: sanitizeText(spec.ask, 500),
  };
  if (json) {
    const doc = capped(
      files,
      (f, t) =>
        `${canonicalJson({ ok: true, ...head, spec, files: f, ...(t ? { truncated: true } : {}) })}\n`,
    );
    if (bytes(doc) > OUT_CAP) {
      throw new MiravizError("E_OUTPUT_TOO_LARGE", `example "${name}" exceeds the output cap`);
    }
    io.out(doc);
  } else {
    const text = capped(
      files,
      (f, t) =>
        `${head.title}\n${head.description}\n\n${JSON.stringify(spec, null, 2)}\n\nfiles:\n${f.map((x) => `  ${x}\n`).join("")}${t ? "truncated: true\n" : ""}`,
    );
    if (bytes(text) > OUT_CAP) {
      throw new MiravizError("E_OUTPUT_TOO_LARGE", `example "${name}" exceeds the output cap`);
    }
    io.out(text);
  }
  return 0;
}

async function copy(
  io: Io,
  json: boolean,
  dir: string,
  name: string,
  cwd: string,
): Promise<number> {
  await lookup(dir, name);
  const files = await filesOf(join(dir, name));
  const dest = resolve(cwd, name);
  if ((await lstat(dest).catch(() => null)) !== null) {
    throw new MiravizError("E_FILE_EXISTS", `"${name}" already exists`, {
      file: name,
      suggestion: "choose another name or delete it first",
    });
  }
  try {
    await mkdir(dest);
  } catch (e) {
    if ((e as { code?: unknown }).code === "EEXIST") {
      throw new MiravizError("E_FILE_EXISTS", `"${name}" already exists`, {
        file: name,
        suggestion: "choose another name or delete it first",
      });
    }
    throw new MiravizError("E_PATH", `cannot write "${name}/"`, { file: name });
  }
  try {
    for (const f of files) {
      const src = join(dir, name, f);
      const st = await lstat(src);
      if (!st.isFile() || st.size > FILE_MAX) throw internal(`${name}/${f} is not copyable`);
      const target = join(dest, f);
      await mkdir(dirname(target), { recursive: true });
      const fh = await open(target, "wx", 0o644);
      try {
        await fh.writeFile(await readFile(src));
      } finally {
        await fh.close();
      }
    }
  } catch (e) {
    await rm(dest, { recursive: true, force: true });
    if (e instanceof MiravizError) throw e;
    throw new MiravizError("E_PATH", `cannot write "${name}/"`, { file: name });
  }
  if (json) {
    io.out(
      capped(
        files,
        (f, t) =>
          `${canonicalJson({ ok: true, dir: name, files: f, ...(t ? { truncated: true } : {}) })}\n`,
      ),
    );
  } else {
    io.out(
      capped(
        files.map((f) => `${name}/${f}\n`),
        (l, t) => `copied ${name}/\n${l.join("")}${t ? "truncated: true\n" : ""}`,
      ),
    );
  }
  return 0;
}

/** `args` are the arguments after `examples`, without `--json`. */
export async function examplesCommand(
  args: string[],
  json: boolean,
  io: Io,
  deps: Deps,
): Promise<number> {
  try {
    if (args.includes("--help") || args.includes("-h")) {
      io.out(`Usage: miraviz ${EXAMPLES_USAGE}\n`);
      return 0;
    }
    const flag = args.find((a) => a.startsWith("-"));
    if (flag !== undefined) {
      return usage(io, json, `unknown flag '${sanitizeText(flag, 100)}'`, "examples");
    }
    const dir = deps.examplesDir ?? defaultExamplesDir();
    const cwd = deps.cwd ?? process.cwd();
    const [sub, ...rest] = args;
    if (sub === "list") {
      return rest.length === 0
        ? await list(io, json, dir)
        : usage(io, json, "examples list takes no arguments", "examples");
    }
    if (sub === "show" || sub === "copy") {
      if (rest.length !== 1) {
        return usage(io, json, `examples ${sub} needs exactly one example name`, "examples");
      }
      return sub === "show"
        ? await show(io, json, dir, rest[0] as string)
        : await copy(io, json, dir, rest[0] as string, cwd);
    }
    return usage(
      io,
      json,
      sub === undefined
        ? "examples needs list, show or copy"
        : `unknown examples command '${sanitizeText(sub, 64)}'`,
      "examples",
    );
  } catch (e) {
    return failFrom(e, io, json);
  }
}

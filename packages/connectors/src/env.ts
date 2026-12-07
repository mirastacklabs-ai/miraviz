// contracts §4: loadEnv(cwd): `<cwd>/.env.local` merged with the MIRAVIZ_* process env vars (U1, D-140).
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { MiravizError, nullProtoRecord } from "@miraviz/core";

const KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** `KEY=VALUE` lines, `#` comment lines, blank lines, optional matching quotes around VALUE, no expansion. */
export function parseEnvFile(text: string): Record<string, string> {
  const out = new Map<string, string>();
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    if (!KEY.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    if (value.length >= 2) {
      const q = value[0];
      if ((q === '"' || q === "'") && value[value.length - 1] === q) value = value.slice(1, -1);
    }
    out.set(key, value);
  }
  return nullProtoRecord(out);
}

/** Largest `.env.local` read (an env file is a handful of lines). */
const MAX_ENV_FILE_BYTES = 256 * 1024;
const ENV_FILE = ".env.local";
/** U1 (D-140): process env vars visible to sources must carry this prefix; `.env.local` names need none. */
export const SECRET_ENV_PREFIX = "MIRAVIZ_";
const NONBLOCK = (constants as { O_NONBLOCK?: number }).O_NONBLOCK ?? 0;
const NOFOLLOW = (constants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;

/** True when `p` is `root` or inside it (same check as the cli's sources-config loader). */
function within(root: string, p: string): boolean {
  const r = relative(root, p);
  return r === "" || (!r.startsWith("..") && !isAbsolute(r));
}

const pathError = (detail: string): MiravizError =>
  new MiravizError("E_PATH", `${ENV_FILE} ${detail}`, { file: ENV_FILE });

/** Reads `<cwd>/.env.local` (U2, D-142): a symlink is followed only when its target stays inside cwd; the file is
 *  opened O_NONBLOCK (a FIFO cannot block) and must be a regular file of at most 256 KiB, read from the same
 *  descriptor. An absent file is empty; anything else that is wrong throws a MiravizError naming the file, never its
 *  content. §4/§8 name no code for this, so the closest existing ones are used: E_FILE_TOO_LARGE for size, E_PATH for
 *  the rest. */
function readEnvFile(cwd: string): Record<string, string> {
  let fd: number | undefined;
  let text: string;
  try {
    const root = realpathSync(cwd);
    const real = realpathSync(join(cwd, ENV_FILE));
    if (!within(root, real)) throw pathError("must not link outside the working directory");
    // C3b review Q02 (D-142): `real` has no symlinks, so O_NOFOLLOW refuses one swapped in since (ELOOP); the
    // descriptor must still be the file at a path that resolves inside cwd.
    fd = openSync(real, constants.O_RDONLY | NONBLOCK | NOFOLLOW);
    const st = fstatSync(fd);
    if (!st.isFile()) throw pathError("is not a regular file");
    const again = realpathSync(real);
    const now = statSync(again);
    if (!within(root, again) || now.dev !== st.dev || now.ino !== st.ino) {
      throw pathError("changed while it was being read");
    }
    if (st.size > MAX_ENV_FILE_BYTES) {
      throw new MiravizError(
        "E_FILE_TOO_LARGE",
        `"${ENV_FILE}" is ${st.size} bytes; the limit is ${MAX_ENV_FILE_BYTES}`,
        { file: ENV_FILE },
      );
    }
    const buf = Buffer.alloc(MAX_ENV_FILE_BYTES + 1);
    let n = 0;
    for (;;) {
      const r = readSync(fd, buf, n, buf.length - n, null);
      n += r;
      if (r === 0 || n >= buf.length) break;
    }
    if (n > MAX_ENV_FILE_BYTES) {
      throw new MiravizError(
        "E_FILE_TOO_LARGE",
        `"${ENV_FILE}" is over the limit of ${MAX_ENV_FILE_BYTES} bytes`,
        { file: ENV_FILE },
      );
    }
    text = buf.subarray(0, n).toString("utf8");
  } catch (e) {
    if (e instanceof MiravizError) throw e;
    const code = (e as { code?: unknown }).code;
    if (code === "ENOENT") return nullProtoRecord(new Map());
    throw pathError(`cannot be read${typeof code === "string" ? ` (${code})` : ""}`);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  return parseEnvFile(text);
}

/** The env sources may read secrets from (U1, D-140): every name defined in `<cwd>/.env.local` (the file's value), plus
 *  process env vars whose names start with `MIRAVIZ_` (these win over the file, even as empty: an empty value then
 *  fails the source's auth with "env var X is not set"). No other process env var is ever visible, so a committed
 *  `miraviz.sources.json` cannot send e.g. GITHUB_TOKEN anywhere. Callers must pass this record (not process.env) to
 *  `resolveSource`/`createConnectorRuntime`. */
export function loadEnv(cwd: string): Record<string, string> {
  const merged = new Map<string, string>(Object.entries(readEnvFile(cwd)));
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && k.startsWith(SECRET_ENV_PREFIX)) merged.set(k, v);
  }
  return nullProtoRecord(merged);
}

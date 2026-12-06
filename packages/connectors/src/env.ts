// contracts §4: loadEnv(cwd): `<cwd>/.env.local` merged with process.env (process.env wins).
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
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

/** Reads `<cwd>/.env.local`: only a regular file up to 256 KiB. An absent file is empty; anything else that is wrong
 *  (EACCES, a directory, too large) throws a MiravizError naming the file, never its content. §4/§8 name no code for
 *  this, so the closest existing ones are used: E_FILE_TOO_LARGE for size, E_PATH for the rest. */
function readEnvFile(cwd: string): Record<string, string> {
  const path = join(cwd, ENV_FILE);
  let text: string;
  try {
    const st = statSync(path);
    if (!st.isFile())
      throw new MiravizError("E_PATH", `${ENV_FILE} is not a regular file`, { file: ENV_FILE });
    if (st.size > MAX_ENV_FILE_BYTES) {
      throw new MiravizError(
        "E_FILE_TOO_LARGE",
        `"${ENV_FILE}" is ${st.size} bytes; the limit is ${MAX_ENV_FILE_BYTES}`,
        { file: ENV_FILE },
      );
    }
    text = readFileSync(path, "utf8");
  } catch (e) {
    if (e instanceof MiravizError) throw e;
    const code = (e as { code?: unknown }).code;
    if (code === "ENOENT") return nullProtoRecord(new Map());
    throw new MiravizError(
      "E_PATH",
      `cannot read ${ENV_FILE}${typeof code === "string" ? ` (${code})` : ""}`,
      { file: ENV_FILE },
    );
  }
  return parseEnvFile(text);
}

/** `<cwd>/.env.local` merged with process.env; process.env wins whenever it defines a name, even as empty (an empty
 *  value then fails the source's auth with "env var X is not set"). */
export function loadEnv(cwd: string): Record<string, string> {
  const merged = new Map<string, string>(Object.entries(readEnvFile(cwd)));
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) merged.set(k, v);
  }
  return nullProtoRecord(merged);
}

// contracts §4: loadEnv(cwd): `<cwd>/.env.local` merged with process.env (process.env wins).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { nullProtoRecord } from "@miraviz/core";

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

/** An absent or unreadable `.env.local` is treated as empty. An empty process.env value does not shadow the file. */
export function loadEnv(cwd: string): Record<string, string> {
  const merged = new Map<string, string>();
  try {
    for (const [k, v] of Object.entries(
      parseEnvFile(readFileSync(join(cwd, ".env.local"), "utf8")),
    )) {
      merged.set(k, v);
    }
  } catch {
    /* absent or unreadable */
  }
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && v !== "") merged.set(k, v);
  }
  return nullProtoRecord(merged);
}

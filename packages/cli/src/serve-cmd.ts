// contracts §9: `miraviz serve --live <spec> [--port <n>] [--no-open] [--json]`. `serve <file.html>` is task X1.
import { spawn } from "node:child_process";
import { lstat, realpath } from "node:fs/promises";
import { win32 } from "node:path";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { MiravizError, canonicalJson, createPipeline, sanitizeText } from "@miraviz/core";
import { startLiveServer } from "@miraviz/server";
import { createDeps } from "./pipeline-deps.js";
import { failFrom, type Deps, type Io } from "./sources-cmd.js";

export const SERVE_USAGE =
  "serve <file.html> | serve --live <spec> [--port <n>] [--no-open] [--json]";

const usageError = (detail: string): MiravizError =>
  new MiravizError("E_USAGE", detail, { suggestion: "run miraviz serve --help" });

interface Parsed {
  live: boolean;
  target: string;
  port?: number;
  open: boolean;
}

function parseArgs(args: string[]): Parsed {
  let live = false;
  let open = true;
  let port: number | undefined;
  let target: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--live") {
      live = true;
      continue;
    }
    if (a === "--no-open") {
      open = false;
      continue;
    }
    if (a === "--port" || a.startsWith("--port=")) {
      if (port !== undefined) throw usageError("--port given twice");
      const v = a === "--port" ? args[++i] : a.slice("--port=".length);
      if (v === undefined || !/^[0-9]{1,5}$/.test(v) || Number(v) < 1024 || Number(v) > 65535) {
        throw usageError("--port needs an integer 1024..65535");
      }
      port = Number(v);
      continue;
    }
    if (a.startsWith("-")) throw usageError(`unknown flag '${sanitizeText(a, 64)}'`);
    if (target !== undefined) throw usageError("serve takes exactly one path");
    target = a;
  }
  if (target === undefined)
    throw usageError(live ? "serve --live needs a spec path" : "serve needs a path");
  if (!live && (port !== undefined || !open)) {
    throw usageError("--port and --no-open apply to serve --live only");
  }
  return { live, target, open, ...(port !== undefined ? { port } : {}) };
}

type SpawnFn = (
  cmd: string,
  args: string[],
  opts: { stdio: "ignore"; detached: true; shell: false },
) => { on(ev: "error", cb: () => void): unknown; unref(): void };

/** The OS opener as an argv array (never a shell string). `target` is an absolute path or a URL. */
export function openerArgv(platform: string, target: string): [string, string[]] {
  return platform === "darwin"
    ? ["/usr/bin/open", [target]]
    : platform === "win32"
      ? [
          // Absolute, so a `rundll32.exe` planted in the working directory is never run (D-103).
          win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "rundll32.exe"),
          ["url.dll,FileProtocolHandler", target],
        ]
      : ["xdg-open", [target]];
}

/** Opens the URL in the default browser: an argv array and no shell (contracts §9 `serve`). Failures are ignored. */
export function openBrowser(
  url: string,
  platform: string = process.platform,
  spawnFn: SpawnFn = spawn as SpawnFn,
): void {
  const [cmd, args] = openerArgv(platform, url);
  try {
    const child = spawnFn(cmd, args, { stdio: "ignore", detached: true, shell: false });
    child.on("error", () => undefined);
    child.unref();
  } catch {
    // no browser: the URL is printed anyway
  }
}

const inside = (root: string, p: string): boolean => {
  const r = relative(root, p);
  return r === "" || (r !== ".." && !r.startsWith(`..${sep}`) && !isAbsolute(r));
};

/** `serve <file.html>`: validates the path (under cwd, a regular .html file) and opens it. No server, no network. */
async function serveFile(target: string, json: boolean, io: Io, deps: Deps): Promise<number> {
  const cwd = deps.cwd ?? process.cwd();
  const shown = sanitizeText(target, 200);
  if (target.includes("\0")) throw new MiravizError("E_PATH", "path contains a NUL byte");
  const outside = new MiravizError("E_PATH", `path "${shown}" is outside the working directory`, {
    suggestion: `move the file under ${cwd}`,
  });
  const notFound = new MiravizError("E_FILE_NOT_FOUND", `file "${shown}" not found`, {
    file: shown,
  });
  const abs = resolve(cwd, target);
  const root = await realpath(cwd).catch(() => resolve(cwd));
  if (!inside(resolve(cwd), abs) && !inside(root, abs)) throw outside;
  let real: string;
  try {
    real = await realpath(abs);
  } catch (e) {
    throw (e as { code?: unknown }).code === "ELOOP" ? outside : notFound;
  }
  if (!inside(root, real)) throw outside;
  const st = await lstat(real).catch(() => null);
  if (st === null || !st.isFile()) throw notFound;
  if (!/\.html$/i.test(real)) {
    throw new MiravizError("E_USAGE", `serve opens .html files, not "${shown}"`, {
      suggestion: "render the spec first, or use serve --live <spec>",
    });
  }
  const platform = deps.platform ?? process.platform;
  const opener = platform === "win32" ? pathToFileURL(real).href : real;
  (deps.openUrl ?? ((u) => openBrowser(u, platform)))(opener);
  const file = relative(root, real).split(sep).join("/");
  if (json) io.out(`${canonicalJson({ ok: true, file })}\n`);
  else io.out(`opened ${sanitizeText(file, 300)}\n`);
  return 0;
}

/** Resolves on the first SIGINT or SIGTERM. */
export function waitForSignal(proc: NodeJS.EventEmitter = process): Promise<void> {
  return new Promise((resolve) => {
    const on = (): void => {
      proc.off("SIGINT", on);
      proc.off("SIGTERM", on);
      resolve();
    };
    proc.on("SIGINT", on);
    proc.on("SIGTERM", on);
  });
}

/** `args` are the arguments after `serve`, without `--json`. */
export async function serveCommand(
  args: string[],
  json: boolean,
  io: Io,
  deps: Deps,
): Promise<number> {
  try {
    if (args.includes("--help") || args.includes("-h")) {
      io.out(`Usage: miraviz ${SERVE_USAGE}\n`);
      return 0;
    }
    const parsed = parseArgs(args);
    if (!parsed.live) return await serveFile(parsed.target, json, io, deps);
    const cwd = deps.cwd ?? process.cwd();
    const session = await createPipeline(createDeps(cwd, deps)).live(parsed.target);
    // Listen for signals before printing the URL, so a signal right after startup is not missed.
    const shutdown = (deps.untilShutdown ?? waitForSignal)();
    const server = await startLiveServer({
      session,
      ...(parsed.port !== undefined ? { port: parsed.port } : {}),
      log: json ? () => undefined : (line) => io.err(`${line}\n`),
    });
    if (json) io.out(`${canonicalJson({ ok: true, url: server.url, port: server.port })}\n`);
    else io.out(`miraviz live: ${server.url}\nPress Ctrl+C to stop.\n`);
    if (parsed.open) (deps.openUrl ?? openBrowser)(server.url);
    await shutdown;
    await server.close();
    return 0;
  } catch (e) {
    return failFrom(e, io, json);
  }
}

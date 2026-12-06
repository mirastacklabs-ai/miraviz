// contracts §9: `miraviz serve --live <spec> [--port <n>] [--no-open] [--json]`. `serve <file.html>` is task X1.
import { spawn } from "node:child_process";
import { MiravizError, canonicalJson, createPipeline, sanitizeText } from "@miraviz/core";
import { startLiveServer } from "@miraviz/server";
import { createDeps } from "./pipeline-deps.js";
import { fail, failFrom, type Deps, type Io } from "./sources-cmd.js";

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

/** Opens the URL in the default browser: an argv array and no shell (contracts §9 `serve`). Failures are ignored. */
export function openBrowser(url: string): void {
  const [cmd, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true, shell: false });
    child.on("error", () => undefined);
    child.unref();
  } catch {
    // no browser: the URL is printed anyway
  }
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
    if (!parsed.live) {
      return fail(io, json, [
        {
          code: "E_INTERNAL",
          severity: "error",
          pointer: "",
          message: "miraviz serve <file.html>: not implemented yet",
        },
      ]);
    }
    const cwd = deps.cwd ?? process.cwd();
    const base = createDeps(cwd, deps);
    const pipelineDeps = deps.pipelineDeps ? deps.pipelineDeps(base) : base;
    const session = await createPipeline(pipelineDeps).live(parsed.target);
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

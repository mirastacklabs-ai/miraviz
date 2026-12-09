// contracts §5.10 "saveSnapshot" (all or nothing): (1) re-fetch every source entry with the request's range and
// overrides, into memory; (2) build the static HTML in memory from those datasets; (3) only if every step succeeded,
// write each snapshot and `<specName>.html` to temp files in their target directories, then rename all of them.
// Any failure writes nothing (renames already done are rolled back from backups) and returns the error.
import { constants } from "node:fs";
import { copyFile, link, lstat, open, rename, rmdir, unlink } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type {
  Dataset,
  PageConfig,
  PageData,
  PanelRequest,
  SnapshotFile,
} from "../contracts/index.js";
import { MiravizError, isMiravizError } from "../errors.js";
import { serializeDataset, snapshotFormatOf } from "../serialize.js";
import { buildLivePanel } from "./live-build.js";
import {
  checkRequest,
  headerView,
  loadEntries,
  panelInputIds,
  panelTimeless,
  type LiveContext,
} from "./live-request.js";
import { extentOf, type TimeRange } from "./load-entries.js";
import { headerRange, headerSources } from "./render-load.js";
import { checkWriteTarget, relPosix } from "./paths.js";

const OUTPUT_MAX_BYTES = 26214400; // 25 MiB (§5.10 output cap)

let seq = 0;
const tempName = (target: string, kind: "tmp" | "bak"): string =>
  join(dirname(target), `.${basename(target)}.${process.pid}.${seq++}.save.${kind}`);

/** `specName` (§5.10): basename without `.miraviz.json`, else without `.json`. */
export function specName(specAbs: string): string {
  const b = basename(specAbs);
  if (b.endsWith(".miraviz.json")) return b.slice(0, -".miraviz.json".length);
  if (b.endsWith(".json")) return b.slice(0, -".json".length);
  return b;
}

const FS_CODES = new Set([
  "ENOSPC",
  "EACCES",
  "EPERM",
  "EISDIR",
  "ENOTDIR",
  "ENOTEMPTY",
  "EROFS",
  "EEXIST",
  "ELOOP",
  "ENAMETOOLONG",
  "EDQUOT",
  "EXDEV",
  "ENOTSUP",
  "EBUSY",
]);
function fsError(e: unknown, cwd: string, target: string): unknown {
  if (isMiravizError(e)) return e;
  const c = (e as { code?: unknown } | null)?.code;
  if (typeof c === "string" && FS_CODES.has(c)) {
    return new MiravizError("E_PATH", `cannot write "${relPosix(cwd, target)}": ${c}`, {
      suggestion:
        "check permissions, free disk space and that the path is not a file or directory clash",
      file: relPosix(cwd, target),
    });
  }
  return e;
}

const exists = async (p: string): Promise<boolean> =>
  lstat(p).then(
    () => true,
    () => false,
  );

interface Output {
  target: string;
  tmp: string;
  write(tmp: string): Promise<void>;
  bak?: string;
  committed: boolean;
}

/** Writes every output to a temp file, then renames all of them; on any failure nothing changes. */
async function writeAll(cwd: string, outputs: Output[]): Promise<void> {
  // Directories this save creates are removed again on failure.
  const created: string[] = [];
  for (const dir of new Set(outputs.map((o) => dirname(o.target)))) {
    let p = dir;
    const missing: string[] = [];
    while (!(await exists(p)) && dirname(p) !== p) {
      missing.push(p);
      p = dirname(p);
    }
    created.push(...missing);
  }
  let current = outputs[0]?.target ?? cwd;
  try {
    for (const o of outputs) {
      current = o.target;
      await o.write(o.tmp);
    }
    for (const o of outputs) {
      current = o.target;
      const st = await lstat(o.target).catch(() => undefined);
      if (st?.isSymbolicLink()) {
        // A backup of a symlink would turn it into a regular file on rollback: refuse it.
        throw Object.assign(new Error("symlink"), { code: "ELOOP" });
      }
      if (st !== undefined) {
        // Recorded before it is created, so a failed copy is cleaned up with the rest.
        const bak = tempName(o.target, "bak");
        o.bak = bak;
        try {
          await link(o.target, bak);
        } catch {
          await copyFile(o.target, bak, constants.COPYFILE_EXCL);
        }
      }
      await rename(o.tmp, o.target);
      o.committed = true;
    }
  } catch (e) {
    for (const o of [...outputs].reverse()) {
      if (o.committed) {
        if (o.bak !== undefined) await rename(o.bak, o.target).catch(() => undefined);
        else await unlink(o.target).catch(() => undefined);
      }
      await unlink(o.tmp).catch(() => undefined);
      if (o.bak !== undefined) await unlink(o.bak).catch(() => undefined);
    }
    for (const d of created.sort((a, b) => b.length - a.length)) {
      await rmdir(d).catch(() => undefined);
    }
    throw fsError(e, cwd, current);
  }
  for (const o of outputs) if (o.bak !== undefined) await unlink(o.bak).catch(() => undefined);
}

const cancelled = (): MiravizError => new MiravizError("E_INTERNAL", "request was cancelled");

export async function liveSaveSnapshot(
  ctx: LiveContext,
  req: PanelRequest,
  signal: AbortSignal,
): Promise<{ files: string[] }> {
  const { deps, spec, specFile, specAbs } = ctx;
  const { cwd } = deps;
  if (signal.aborted) throw cancelled();
  const nowMs = deps.clock.nowMs();
  const checked = checkRequest(ctx, req, null, nowMs);
  const fetchedAt = new Date(nowMs).toISOString();

  // (1) every entry into memory (source entries re-fetched; file entries are needed to render).
  const dataIds = Object.keys(spec.data);
  const loaded = await loadEntries(ctx, dataIds, checked, signal);
  const entries: Record<string, Dataset> = Object.create(null) as Record<string, Dataset>;
  for (const [id, l] of loaded) entries[id] = l.dataset;

  // (2) the static page, in memory.
  const theme = spec.theme ?? "light";
  const tokens = deps.themes[theme];
  const columns = spec.layout?.columns ?? 1;
  const range =
    checked.range === null ? null : { fromMs: checked.range.fromMs, toMs: checked.range.toMs };
  const payloads = spec.panels.map((panel, panelIndex) => {
    const own: Record<string, Dataset> = Object.create(null) as Record<string, Dataset>;
    for (const id of panelInputIds(panel)) own[id] = entries[id] as Dataset;
    return buildLivePanel(
      ctx,
      panelIndex,
      own,
      panelTimeless(ctx, panel) ? null : range,
      "snapshot",
    );
  });
  const ranges: Record<string, TimeRange | undefined> = {};
  for (const id of dataIds) {
    const l = loaded.get(id);
    if (l === undefined) continue;
    ranges[id] =
      l.source !== undefined && !l.source.timeless ? (range ?? undefined) : extentOf(l.dataset);
  }
  const config: PageConfig = {
    v: 1,
    mode: "snapshot",
    version: deps.version,
    title: spec.title,
    ask: spec.ask,
    theme,
    tokens,
    columns,
    header: {
      sources: headerSources(spec, headerView(ctx, checked.overrides)),
      ...headerRange({ ranges }),
    },
    panels: payloads.map((p) => p.config),
  };
  const data: PageData = { v: 1, panels: {} };
  for (const p of payloads) data.panels[p.config.id] = p.data;
  const html = deps.html.renderPage({ mode: "snapshot", config, data, version: deps.version });
  const htmlBytes = new TextEncoder().encode(html);
  if (htmlBytes.byteLength > OUTPUT_MAX_BYTES) {
    throw new MiravizError(
      "E_OUTPUT_TOO_LARGE",
      `html output would be ${(htmlBytes.byteLength / 1048576).toFixed(1)} MiB; the limit is 25 MiB`,
      { suggestion: "reduce series (topk), range (window) or log lines" },
    );
  }

  // (3) snapshots + HTML: targets checked, temp files written, then renamed.
  const outputs: Output[] = [];
  for (const id of dataIds) {
    const l = loaded.get(id);
    const e = spec.data[id];
    if (l?.source === undefined || e === undefined || !("source" in e)) continue;
    const { name, def, format, timeless } = l.source;
    const flavor = (def as { flavor?: string }).flavor;
    const data = serializeDataset(l.dataset);
    const file = {
      miravizSnapshot: snapshotFormatOf(data),
      miravizVersion: deps.version,
      spec: { file: specFile, dataId: id },
      provenance: {
        type: "source",
        source: name,
        connector: def.type,
        ...(flavor !== undefined ? { flavor } : {}),
        query: e.query,
        range: timeless ? null : checked.range,
        fetchedAt,
        format,
      },
      data,
    } as unknown as SnapshotFile;
    const target = resolve(deps.snapshots.path(cwd, specAbs, id));
    outputs.push({
      target,
      tmp: tempName(target, "tmp"),
      write: (tmp) => deps.snapshots.write(tmp, file, cwd),
      committed: false,
    });
  }
  const htmlTarget = join(dirname(specAbs), `${specName(specAbs)}.html`);
  outputs.push({
    target: htmlTarget,
    tmp: tempName(htmlTarget, "tmp"),
    write: async (tmp) => {
      const fh = await open(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
      try {
        await fh.writeFile(htmlBytes);
        await fh.sync();
      } finally {
        await fh.close();
      }
    },
    committed: false,
  });
  for (const o of outputs) {
    await checkWriteTarget(cwd, o.target);
    // Q05: a symlink at a target is refused (a backup of it would not restore it).
    if ((await lstat(o.target).catch(() => undefined))?.isSymbolicLink()) {
      throw new MiravizError(
        "E_PATH",
        `cannot write "${relPosix(cwd, o.target)}": it is a symlink`,
        {
          suggestion: "remove the symlink or pick another spec location",
          file: relPosix(cwd, o.target),
        },
      );
    }
  }
  if (signal.aborted) throw cancelled();
  await writeAll(cwd, outputs);
  return { files: outputs.map((o) => relPosix(cwd, o.target)) };
}

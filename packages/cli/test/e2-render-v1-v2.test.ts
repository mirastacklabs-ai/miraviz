// E2 (D-184): the old (version 1) pyroscope-cpu example and its version-2 conversion render to identical HTML bytes.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { canonicalJson, deserializeDataset, serializeDataset } from "@miraviz/core";
import type { SnapshotFile } from "@miraviz/core";
import { run } from "../src/index.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const example = join(ROOT, "examples/pyroscope-cpu/data/cpu.snapshot.json");
let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "miraviz-e2-render-"));
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

describe("old format (version 1) vs version 2", () => {
  it("renders to the same bytes as its version-2 conversion", async () => {
    const raw = JSON.parse(readFileSync(example, "utf8")) as SnapshotFile;
    expect(raw.miravizSnapshot).toBe(1);
    const converted = serializeDataset(deserializeDataset(raw.data));
    const render = async (dir: string, text: string): Promise<string> => {
      mkdirSync(join(dir, "data"), { recursive: true });
      writeFileSync(join(dir, "data/cpu.snapshot.json"), text);
      cpSync(
        join(ROOT, "examples/pyroscope-cpu/spec.miraviz.json"),
        join(dir, "spec.miraviz.json"),
      );
      let o = "";
      const code = await run(
        ["render", "spec.miraviz.json", "--html", "--out", "out", "--json"],
        { out: (x) => (o += x), err: (x) => (o += x) },
        { cwd: dir },
      );
      expect(code, o).toBe(0);
      return readFileSync(join(dir, "out/spec.html"), "utf8");
    };
    const a = await render(join(cwd, "a"), readFileSync(example, "utf8"));
    const b = await render(
      join(cwd, "b"),
      canonicalJson({ ...raw, miravizSnapshot: 2, data: converted } as never),
    );
    expect(b).toBe(a);
  });
});

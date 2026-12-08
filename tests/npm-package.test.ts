// C5 (D-159): the shape of the one published package, `miraviz` (the repo root). Nothing here publishes.
import { statSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (f: string) => readFileSync(join(ROOT, f), "utf8");
const pkg = JSON.parse(read("package.json"));

describe("npm package", () => {
  it("is the public CLI package with provenance", () => {
    expect(pkg.name).toBe("miraviz");
    expect(pkg.private).toBeUndefined();
    expect(pkg.license).toBe("Apache-2.0");
    expect(pkg.engines.node).toBe(">=22.12");
    expect(pkg.publishConfig).toEqual({ access: "public", provenance: true });
    expect(pkg.repository.url).toBe("git+https://github.com/mirastacklabs-ai/miraviz.git");
    expect(pkg.bin).toEqual({ miraviz: "plugin/bin/miraviz" });
    expect(pkg.keywords.length).toBeGreaterThan(3);
  });

  it("ships a whitelist: launcher, bundle, assets, examples and the legal files, nothing else", () => {
    expect(pkg.files).toEqual([
      "plugin/bin/miraviz",
      "plugin/bin/miraviz.mjs",
      "plugin/bin/assets/",
      "plugin/examples/",
      "README.md",
      "LICENSE",
      "NOTICE",
      "THIRD_PARTY_NOTICES.md",
    ]);
    for (const f of [
      "README.md",
      "LICENSE",
      "NOTICE",
      "THIRD_PARTY_NOTICES.md",
      "plugin/bin/miraviz",
    ]) {
      expect(statSync(join(ROOT, f)).isFile(), f).toBe(true);
    }
    expect(statSync(join(ROOT, "plugin/bin/miraviz")).mode & 0o111).not.toBe(0);
  });

  it("keeps every internal package private (only `miraviz` is published)", () => {
    const dirs = [
      "adapters",
      "cli",
      "connectors",
      "core",
      "html",
      "profile",
      "raster",
      "render-echarts",
      "render-flame",
      "render-trace",
      "server",
      "snapshot",
      "themes",
      "transform",
    ];
    for (const d of dirs) {
      const p = JSON.parse(read(`packages/${d}/package.json`));
      expect(p.private, d).toBe(true);
      expect(p.name.startsWith("@miraviz/"), d).toBe(true);
    }
  });

  it("changesets is configured for public access and ignores private packages' versions", () => {
    const c = JSON.parse(read(".changeset/config.json"));
    expect(c.access).toBe("public");
    expect(c.privatePackages).toEqual({ version: false, tag: false });
  });

  it("the release workflow is manual, gated by the `release` environment and uses OIDC, not a token", () => {
    const wf = read(".github/workflows/release.yml");
    expect(wf).toMatch(/^on:\s*\n\s+workflow_dispatch:/m);
    expect(wf).not.toMatch(/^\s+(push|pull_request|schedule|release):/m);
    expect(wf).toContain("environment: release");
    expect(wf).toContain("id-token: write");
    expect(wf).toContain("npm publish --provenance --access public");
    expect(wf).not.toMatch(/NPM_TOKEN|NODE_AUTH_TOKEN/);
    // Every `uses:` is pinned to a full commit SHA.
    for (const m of wf.matchAll(/uses:\s*(\S+)/g)) expect(m[1], m[1]).toMatch(/@[0-9a-f]{40}$/);
  });
});

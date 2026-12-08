// C5 (D-159): the shape of the one published package, `miraviz` (the repo root). Nothing here publishes.
import { spawnSync } from "node:child_process";
import { statSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (f: string) => readFileSync(join(ROOT, f), "utf8");
const pkg = JSON.parse(read("package.json"));

/** The top-level jobs of a workflow file: job id -> its text (two-space-indented keys under `jobs:`). */
function jobs(wf: string): Record<string, string> {
  const body = wf.slice(wf.search(/^jobs:\s*$/m));
  const out: Record<string, string> = {};
  const parts = body.split(/^ {2}([A-Za-z0-9_-]+):\s*$/m);
  for (let i = 1; i < parts.length; i += 2) out[parts[i] as string] = parts[i + 1] as string;
  return out;
}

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
    expect(wf).not.toMatch(/NPM_TOKEN|NODE_AUTH_TOKEN/);
    // Every `uses:` is pinned to a full commit SHA.
    for (const m of wf.matchAll(/uses:\s*(\S+)/g)) expect(m[1], m[1]).toMatch(/@[0-9a-f]{40}$/);
  });

  it("the release workflow builds without credentials, then publishes the built tarball (Q04, Q05, Q11)", () => {
    const wf = read(".github/workflows/release.yml");
    const j = jobs(wf);
    expect(Object.keys(j)).toEqual(["build", "publish", "wiki"]);
    const { build = "", publish = "", wiki = "" } = j;
    // Only `main`, on the jobs that build or publish.
    for (const job of [build, publish])
      expect(job).toContain("if: github.ref == 'refs/heads/main'");
    // id-token only on publish; no dependency cache anywhere (a poisoned cache must not reach the release).
    expect(wf.match(/id-token:/g)).toHaveLength(1);
    expect(publish).toContain("id-token: write");
    expect(wf).not.toMatch(/^\s+cache:/m);
    // Every checkout drops its credentials.
    const checkouts = wf.match(/uses: actions\/checkout@/g) ?? [];
    expect(checkouts.length).toBeGreaterThan(0);
    expect(wf.match(/persist-credentials: false/g)).toHaveLength(checkouts.length);
    // build: no environment, no OIDC; CI steps, a clean tree, then npm pack and an artifact with its sha256.
    expect(build).not.toContain("environment:");
    for (const step of [
      "pnpm install --frozen-lockfile",
      "pnpm test",
      "scripts/check-generated.sh",
      "git status --porcelain",
      "npm pack",
      "sha256sum",
      "actions/upload-artifact@",
    ])
      expect(build, step).toContain(step);
    // publish: the `release` environment, no build, no install; it verifies and publishes the artifact.
    expect(publish).toContain("environment: release");
    expect(publish).toContain("needs: build");
    expect(publish).not.toMatch(/pnpm|npm ci|npm install(?! --global npm@)/);
    expect(publish).toContain("sparse-checkout");
    for (const step of ["actions/download-artifact@", "sha256sum -c", "scripts/npm-unpublished.sh"])
      expect(publish, step).toContain(step);
    expect(publish).toMatch(/npm publish "\.\/miraviz-\$\{V\}\.tgz" --provenance --access public/);
    const order = ["sha256sum -c", "run: sh scripts/npm-unpublished.sh", "run: npm publish"].map(
      (s) => publish.indexOf(s),
    );
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // wiki: after publish; the token is only in its push step, never in a checkout or the build step.
    expect(wiki).toContain("needs: publish");
    expect(wf.match(/secrets\.GITHUB_TOKEN|github\.token/g)).toHaveLength(1);
    const push = wiki.slice(wiki.lastIndexOf("- name:"));
    expect(push).toContain("secrets.GITHUB_TOKEN");
    expect(push).toMatch(
      /git -c "http\.extraheader=AUTHORIZATION: basic \$auth" push "https:\/\/github\.com\//,
    );
    expect(wf.match(/\bgit\b[^\n#]*\bpush\b/g)).toHaveLength(1); // the push step is the only push
  });

  it("npm pack lists only the whitelist: no dotfiles, no .miraviz, no tests (Q11)", () => {
    const r = spawnSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    expect(r.status, r.stderr).toBe(0);
    const files: string[] = JSON.parse(r.stdout)[0].files.map((f: { path: string }) => f.path);
    const allowed = (f: string) =>
      f === "package.json" ||
      (pkg.files as string[]).some((w) => (w.endsWith("/") ? f.startsWith(w) : f === w));
    expect(files.filter((f) => !allowed(f))).toEqual([]);
    expect(files.filter((f) => f.split("/").some((s) => s.startsWith(".")))).toEqual([]);
    expect(files.filter((f) => /(^|\/)(tests?|__tests__)\/|\.test\.|\.spec\./.test(f))).toEqual([]);
    for (const must of [
      "plugin/bin/miraviz",
      "plugin/bin/miraviz.mjs",
      "plugin/bin/assets/resvg.wasm",
      "plugin/examples/error-rate/spec.miraviz.json",
      "NOTICE",
      "THIRD_PARTY_NOTICES.md",
    ])
      expect(files, must).toContain(must);
  });

  it("NOTICE carries the Apache ECharts attribution (Q10)", () => {
    const notice = read("NOTICE");
    expect(notice).toContain("Apache ECharts\nCopyright 2017-2024 The Apache Software Foundation");
    expect(notice).toContain(
      "This product includes software developed at\nThe Apache Software Foundation",
    );
  });
});

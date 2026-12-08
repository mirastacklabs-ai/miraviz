// C5 (D-159, D-166): the shape of the one published package, `@mirastacklabs/miraviz` (the repo root).
// Nothing here publishes.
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

/** The steps of a job: each `- ` item at the steps indentation (six spaces), comment-only lines dropped. */
function steps(job: string): string[] {
  const code = job
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");
  return code.split(/^ {6}- /m).slice(1);
}

describe("npm package", () => {
  it("is the public, scoped CLI package with provenance; the command stays `miraviz` (D-166)", () => {
    expect(pkg.name).toBe("@mirastacklabs/miraviz");
    expect(pkg.private).toBeUndefined();
    expect(pkg.license).toBe("Apache-2.0");
    expect(pkg.engines.node).toBe(">=22.12");
    expect(pkg.publishConfig).toEqual({ access: "public", provenance: true });
    expect(pkg.repository.url).toBe("git+https://github.com/mirastacklabs-ai/miraviz.git");
    expect(pkg.bin).toEqual({ miraviz: "plugin/bin/miraviz" });
    expect(pkg.keywords.length).toBeGreaterThan(3);
  });

  it("ships a whitelist: launcher, bundle, assets, examples, skills + their installer and the legal files, nothing else", () => {
    expect(pkg.files).toEqual([
      "plugin/bin/miraviz",
      "plugin/bin/miraviz.mjs",
      "plugin/bin/assets/",
      "plugin/examples/",
      "plugin/skills/", // D3 (D-168): the skills the postinstall copies
      "packages/cli/scripts/postinstall.mjs",
      "packages/cli/scripts/skills.mjs",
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
      "packages/cli/scripts/postinstall.mjs",
      "packages/cli/scripts/skills.mjs",
      "plugin/skills/visualize/SKILL.md",
      "plugin/skills/export/SKILL.md",
    ]) {
      expect(statSync(join(ROOT, f)).isFile(), f).toBe(true);
    }
    expect(statSync(join(ROOT, "plugin/bin/miraviz")).mode & 0o111).not.toBe(0);
  });

  it("postinstall is the only npm lifecycle script (D-177; no prepublish/prepare/install hooks)", () => {
    const LIFECYCLE = [
      "preinstall",
      "install",
      "postinstall",
      "prepublish",
      "preprepare",
      "prepare",
      "postprepare",
      "prepublishOnly",
      "prepack",
      "postpack",
      "publish",
      "postpublish",
      "preuninstall",
      "uninstall",
      "postuninstall",
      "preversion",
      "version",
      "postversion",
      "dependencies",
      "prerestart",
      "restart",
      "postrestart",
    ];
    expect(Object.keys(pkg.scripts).filter((s) => LIFECYCLE.includes(s))).toEqual(["postinstall"]);
    expect(pkg.scripts.postinstall).toBe("node packages/cli/scripts/postinstall.mjs");
    // The installer is dependency-free: node built-ins only.
    for (const f of ["packages/cli/scripts/postinstall.mjs", "packages/cli/scripts/skills.mjs"]) {
      const imports = [...read(f).matchAll(/(?:from|import\()\s*"([^"]+)"/g)].map((m) => m[1]);
      expect(
        imports.filter((i) => !i!.startsWith("node:") && i !== "./skills.mjs"),
        f,
      ).toEqual([]);
      expect(read(f), f).not.toMatch(/\bfetch\(|node:(https?|net|dgram|child_process)/);
    }
  });

  it("keeps every internal package private (only `@mirastacklabs/miraviz` is published)", () => {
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

  it("the release workflow is manual, gated by the `release` environment and stages with OIDC or a stage-only token", () => {
    const wf = read(".github/workflows/release.yml");
    expect(wf).toMatch(/^on:\s*\n\s+workflow_dispatch:/m);
    expect(wf).not.toMatch(/^\s+(push|pull_request|schedule|release):/m);
    expect(wf).not.toMatch(/NODE_AUTH_TOKEN/);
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
    // D-181: OIDC staging runs on Node 24 with npm 12.2.2 (as the working mirafleet job).
    expect(publish).toContain('node-version: "24"');
    expect(publish).toContain("npm@12.2.2");
    expect(publish).not.toContain(".nvmrc");
    for (const step of ["actions/download-artifact@", "sha256sum -c", "scripts/npm-unpublished.sh"])
      expect(publish, step).toContain(step);
    // D-166: npm only stages the verified tarball; the maintainer approves it on npmjs.com with 2FA.
    expect(publish).toContain('npm stage publish "./${TGZ}" --provenance --access public');
    expect(wf).not.toMatch(/\bnpm publish\b/);
    expect(publish).toContain("https://www.npmjs.com/settings/mirastacklabs/staged-packages");
    expect(publish).toContain('sh scripts/npm-unpublished.sh "$NAME" "$V"');
    const order = ["sha256sum -c", "run: sh scripts/npm-unpublished.sh", "npm stage publish"].map(
      (s) => publish.indexOf(s),
    );
    expect(order).not.toContain(-1);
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

  it("NPM_TOKEN (optional, first publish only) reaches the stage step alone, via env, into a 0600 userconfig (D-166)", () => {
    const wf = read(".github/workflows/release.yml");
    const { publish = "" } = jobs(wf);
    // The only secrets: GITHUB_TOKEN (wiki push) and NPM_TOKEN (stage step).
    expect(wf.match(/secrets\.[A-Za-z_]+/g)?.sort()).toEqual([
      "secrets.GITHUB_TOKEN",
      "secrets.NPM_TOKEN",
    ]);
    const all = Object.values(jobs(wf)).flatMap(steps);
    const withToken = all.filter((st) => st.includes("NPM_TOKEN"));
    expect(withToken).toHaveLength(1);
    const stage = withToken[0] as string;
    expect(stage).toContain("npm stage publish");
    expect(steps(publish)).toContain(stage);
    // Passed through the step's env only, never interpolated into the script, never echoed or traced.
    expect(stage).toMatch(
      /^ {8}env:\n(?: {10}\S.*\n)*? {10}NPM_TOKEN: \$\{\{ secrets\.NPM_TOKEN \}\}$/m,
    );
    const run = stage.slice(stage.indexOf("run: |"));
    expect(run).not.toContain("${{");
    expect(run).not.toMatch(/echo[^\n]*NPM_TOKEN|set -x|cat[^\n]*npmrc/);
    expect(run).toContain('if [ -n "${NPM_TOKEN:-}" ]; then');
    expect(run).toMatch(
      /\( umask 077; printf '[^']*_authToken=%s\\n' "\$NPM_TOKEN" >"\$RUNNER_TEMP\/npmrc" \)/,
    );
    expect(run).toContain('export NPM_CONFIG_USERCONFIG="$RUNNER_TEMP/npmrc"');
    expect(stage).not.toContain("with:");
  });

  it("the tarball name comes from `npm pack --json` and is the scoped one (D-166)", () => {
    const wf = read(".github/workflows/release.yml");
    const { build = "", publish = "" } = jobs(wf);
    expect(wf).not.toMatch(/miraviz-\$/); // no hard-coded unscoped tarball name
    expect(build).toContain("npm pack --ignore-scripts --json");
    expect(build).toContain("r[0].filename");
    for (const out of ["name", "version", "tarball", "sha256"])
      expect(build, out).toContain(`${out}: \${{ steps.pack.outputs.${out} }}`);
    expect(publish).toContain("TGZ: ${{ needs.build.outputs.tarball }}");
    expect(publish).toContain("NAME: ${{ needs.build.outputs.name }}");
    const r = spawnSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    expect(r.status, r.stderr).toBe(0);
    const [packed] = JSON.parse(r.stdout);
    expect(packed.name).toBe("@mirastacklabs/miraviz");
    expect(packed.filename).toBe(`mirastacklabs-miraviz-${pkg.version}.tgz`);
  });

  it("the wiki job checks out and pushes the wiki's default branch, read from its HEAD", () => {
    const { wiki = "" } = jobs(read(".github/workflows/release.yml"));
    expect(wiki).toContain(
      'git ls-remote --symref "https://github.com/${GITHUB_REPOSITORY}.wiki.git" HEAD',
    );
    expect(wiki).toContain("ref: ${{ steps.wikihead.outputs.branch }}");
    expect(wiki).toContain("WIKI_BRANCH: ${{ steps.wikihead.outputs.branch }}");
    expect(wiki).toContain('"HEAD:refs/heads/${WIKI_BRANCH}"');
    // Steps run in order: detect, then check out the wiki, then push.
    const order = [
      "id: wikihead",
      "repository: ${{ github.repository }}.wiki",
      "HEAD:refs/heads/",
    ].map((s) => wiki.indexOf(s));
    expect(order).not.toContain(-1);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // No branch name is assumed.
    expect(wiki).not.toMatch(/refs\/heads\/(master|main)\b|ref: (master|main)\b/);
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
      "plugin/skills/visualize/SKILL.md",
      "plugin/skills/visualize/references/spec-reference.md",
      "plugin/skills/export/SKILL.md",
      "packages/cli/scripts/postinstall.mjs",
      "packages/cli/scripts/skills.mjs",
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

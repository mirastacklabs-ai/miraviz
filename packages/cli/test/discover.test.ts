// D2 (D-168, contracts §9): `miraviz sources discover <source>`: flags, exit codes, envelopes, caps, no files written.
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run } from "../src/index.js";

/** A minimal recorded-HTTP fake (the connectors harness is outside this package, §1.2): global fetch is replaced, each
 *  call must match the next interaction exactly (path and query), and only *.test hosts are ever answered. */
interface Interaction {
  request: { method: "GET"; path: string; query: Record<string, string> };
  response: { status?: number; bodyJson?: unknown; body?: string; networkError?: string };
}
function createFakeFetch({ interactions }: { interactions: Interaction[] }) {
  const queue = [...interactions];
  const mismatches: string[] = [];
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const u = new URL(url);
    const want = queue.shift();
    const query = Object.fromEntries([...u.searchParams.entries()].sort());
    const wantQuery = Object.fromEntries(Object.entries(want?.request.query ?? {}).sort());
    if (
      !u.hostname.endsWith(".test") ||
      want === undefined ||
      want.request.method !== init.method ||
      want.request.path !== u.pathname ||
      !isDeepStrictEqual(query, wantQuery)
    ) {
      mismatches.push(`unexpected ${init.method} ${u.pathname}${u.search}`);
      throw new TypeError("fetch failed", { cause: { code: "EUNEXPECTED" } });
    }
    if (init.redirect !== "manual") mismatches.push("redirects must not be followed");
    const r = want.response;
    if (r.networkError !== undefined) {
      throw new TypeError("fetch failed", { cause: { code: r.networkError } });
    }
    const body = r.bodyJson !== undefined ? JSON.stringify(r.bodyJson) : (r.body ?? "");
    return new Response(body, { status: r.status ?? 200 });
  };
  return {
    fetch,
    assertDone(): void {
      expect(mismatches).toEqual([]);
      expect(queue).toHaveLength(0);
    },
  };
}

const TOKEN = "fake-disc-token-9f1";
const NOW = Date.UTC(2026, 0, 1, 12, 0, 0);
const HOUR = { start: String(NOW / 1000 - 3600), end: String(NOW / 1000) };
let cwd: string;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "miraviz-d2-"));
  writeFileSync(
    join(cwd, "miraviz.sources.json"),
    JSON.stringify({
      sources: {
        prom: {
          type: "prometheus",
          url: "https://prom.test",
          auth: { type: "bearer", tokenEnv: "MIRAVIZ_TOK" },
        },
        traces: { type: "jaeger", url: "https://jaeger.test" },
      },
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(cwd, { recursive: true, force: true });
});

const ok = (data: unknown): Interaction["response"] => ({
  status: 200,
  bodyJson: { status: "success", data },
});
const get = (
  path: string,
  query: Record<string, string>,
  response: Interaction["response"],
): Interaction => ({ request: { method: "GET", path, query }, response });

async function exec(argv: string[], interactions: Interaction[] = []) {
  const fake = createFakeFetch({ interactions });
  vi.stubGlobal("fetch", fake.fetch);
  let out = "";
  let err = "";
  const code = await run(
    argv,
    { out: (s) => (out += s), err: (s) => (err += s) },
    { cwd, env: { MIRAVIZ_TOK: TOKEN }, clock: { nowMs: () => NOW } },
  );
  return { code, out, err, fake };
}

describe("sources discover: success", () => {
  it("defaults to the type's first kind and the last hour; --json is one document, nothing on stderr", async () => {
    const r = await exec(
      ["sources", "discover", "prom", "--json"],
      [
        get(
          "/api/v1/label/__name__/values",
          { ...HOUR, limit: "501" },
          ok(["up", "http_requests_total"]),
        ),
      ],
    );
    r.fake.assertDone();
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(r.out).toBe(
      '{"count":2,"kind":"metrics","names":["http_requests_total","up"],"ok":true,"source":"prom","truncated":false,"type":"prometheus"}\n',
    );
    expect(readdirSync(cwd)).toEqual(["miraviz.sources.json"]); // never writes a snapshot or any file
  });

  it("passes --kind, --label, --match, --from/--to and --limit (both flag forms)", async () => {
    const r = await exec(
      [
        "sources",
        "discover",
        "prom",
        "--kind=label-values",
        "--label",
        "service",
        "--match",
        '{__name__="up"}',
        "--from",
        "2026-01-01T00:00:00Z",
        "--to=2026-01-01T06:00:00Z",
        "--limit",
        "2",
        "--json",
      ],
      [
        get(
          "/api/v1/label/service/values",
          {
            start: "1767225600",
            end: "1767247200",
            limit: "3",
            "match[]": '{__name__="up"}',
          },
          ok(["c", "a", "b"]),
        ),
      ],
    );
    r.fake.assertDone();
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual({
      ok: true,
      source: "prom",
      type: "prometheus",
      kind: "label-values",
      label: "service",
      names: ["a", "b"],
      count: 2,
      truncated: true,
    });
  });

  it("D-189 human output: plain names bare, unsafe or spaced names quoted as JSON strings", async () => {
    const names = [
      "plain_name",
      "a b",
      '"x',
      "truncated: true",
      "\x1b[31m",
      "\u202e",
      "\ud800",
      "l1\nl2",
      " ",
    ];
    const r = await exec(
      ["sources", "discover", "prom"],
      [get("/api/v1/label/__name__/values", { ...HOUR, limit: "501" }, ok(names))],
    );
    expect(r.code).toBe(0);
    // exact names in UTF-16 order
    expect(r.out).toBe(
      [
        '"\\u001b[31m"',
        '" "',
        '"\\"x"',
        '"a b"',
        '"l1\\nl2"',
        "plain_name",
        '"truncated: true"',
        '"\\u202e"',
        '"\\ud800"',
      ].join("\n") + "\n",
    );
    expect(r.out).not.toContain("\x1b");
  });

  it("D-189 human output: a real trailer is the only bare 'truncated: true' line", async () => {
    const r = await exec(
      ["sources", "discover", "prom", "--limit", "2"],
      [
        get(
          "/api/v1/label/__name__/values",
          { ...HOUR, limit: "3" },
          ok(["truncated: true", "a", "b"]),
        ),
      ],
    );
    expect(r.out).toBe("a\nb\ntruncated: true\n");
    const q = await exec(
      ["sources", "discover", "prom"],
      [
        get(
          "/api/v1/label/__name__/values",
          { ...HOUR, limit: "501" },
          ok(["truncated: true", "a"]),
        ),
      ],
    );
    expect(q.out).toBe('a\n"truncated: true"\n'); // no bare trailer line: not truncated
  });

  it("D-189 --json: names are exact and every unsafe character is written as \\uXXXX", async () => {
    const names = [
      " a  b ",
      "a\tb",
      "e\x1b[0m",
      "d\x7f",
      "c1\x85",
      "bi\u202e",
      "ls\u2028",
      "z\ufeff",
      "lone\ud800",
      "tag\u{e0041}",
      "iso\u2066\u2067\u2068\u2069",
      "zw\u200b\u200c\u200d\u200e\u200f",
      "wj\u2060\u061c",
      "csi\u009b",
      "tagend\u{e007f}",
    ];
    const r = await exec(
      ["sources", "discover", "prom", "--json"],
      [get("/api/v1/label/__name__/values", { ...HOUR, limit: "501" }, ok(names))],
    );
    expect(r.code).toBe(0);
    /* eslint-disable no-control-regex */
    const raw =
      /[\x00-\x09\x0b-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069\u200b-\u200f\u2060\u061c\ufeff\u{e0000}-\u{e007f}\ud800-\udfff]/u;
    /* eslint-enable no-control-regex */
    expect(raw.test(r.out)).toBe(false);
    expect(r.out).toContain("\\u007f");
    expect(r.out).toContain("\\u0085");
    expect(r.out).toContain("\\u202e");
    expect(r.out).toContain("\\u2028");
    expect(r.out).toContain("\\ufeff");
    expect(r.out).toContain("\\ud800");
    expect(r.out).toContain("\\udb40\\udc41");
    const doc = JSON.parse(r.out) as { names: string[] };
    expect(doc.names).toEqual([...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  });

  // Q01: default-ignorable and format characters outside the first D-189 set, and blank-looking characters.
  const INVISIBLE = [
    "\u00ad",
    "\u034f",
    "\u115f",
    "\u1160",
    "\u17b4",
    "\u17b5",
    "\u180b",
    "\u180f",
    "\u2061",
    "\u2064",
    "\u206a",
    "\u206f",
    "\u3164",
    "\ufe00",
    "\ufe0f",
    "\uffa0",
    "\ufff9",
    "\ufffb",
    "\u{e0100}",
    "\u{e01ef}",
  ];
  const hex4 = (c: string): string =>
    [...c]
      .flatMap((ch) => {
        const cp = ch.codePointAt(0) as number;
        if (cp < 0x10000) return [cp];
        const o = cp - 0x10000;
        return [0xd800 + (o >> 10), 0xdc00 + (o & 0x3ff)];
      })
      .map((u) => `\\u${u.toString(16).padStart(4, "0")}`)
      .join("");

  it.each(INVISIBLE)("Q01: U+%s is escaped in --json and quoted+escaped in text", async (c) => {
    const name = `http_requests_total${c}`;
    const resp = [get("/api/v1/label/__name__/values", { ...HOUR, limit: "501" }, ok([name]))];
    const j = await exec(["sources", "discover", "prom", "--json"], resp);
    expect(j.out).toContain(hex4(c));
    expect(j.out).not.toContain(c);
    expect((JSON.parse(j.out) as { names: string[] }).names).toEqual([name]);
    const h = await exec(["sources", "discover", "prom"], resp);
    expect(h.out).toBe(`"http_requests_total${hex4(c)}"\n`);
  });

  it("Q01: blank-looking characters are quoted in text mode", async () => {
    const names = ["a\u2800b", "a\u2003b", "a\u00a0b", "a\u3000b", "\u2800"];
    const r = await exec(
      ["sources", "discover", "prom"],
      [get("/api/v1/label/__name__/values", { ...HOUR, limit: "501" }, ok(names))],
    );
    for (const l of r.out.trimEnd().split("\n")) expect(l.startsWith('"')).toBe(true);
    expect(r.out.trimEnd().split("\n")).toHaveLength(names.length);
  });

  it("Q02/Q03: private-use, unassigned and long combining runs are quoted", async () => {
    const names = [
      "truncated:\ue000true",
      "a\u{10ffff}b",
      "a\u0378b",
      `a${"\u0301".repeat(4)}`,
      `a${"\u0301".repeat(3)}`,
      "caf\u0065\u0301",
    ];
    const r = await exec(
      ["sources", "discover", "prom"],
      [get("/api/v1/label/__name__/values", { ...HOUR, limit: "501" }, ok(names))],
    );
    const lines = r.out.trimEnd().split("\n");
    expect(lines).toHaveLength(names.length);
    const bare = lines.filter((l) => !l.startsWith('"'));
    expect(bare.sort()).toEqual([`a${"\u0301".repeat(3)}`, "caf\u0065\u0301"].sort());
  });

  it("Q01: the trailer cannot be faked by a name, bare or lookalike", async () => {
    const names = [
      "truncated:\u3164true",
      "truncated:\u2800true",
      "truncated:\u00a0true",
      "truncated:\u00adtrue",
      "truncated: true",
      "truncated:\u200btrue",
    ];
    const r = await exec(
      ["sources", "discover", "prom"],
      [get("/api/v1/label/__name__/values", { ...HOUR, limit: "501" }, ok(names))],
    );
    const lines = r.out.trimEnd().split("\n");
    expect(lines).toHaveLength(names.length);
    expect(lines).not.toContain("truncated: true"); // every name is quoted, no bare trailer line
    for (const l of lines) expect(l.startsWith('"')).toBe(true);
    // a real trailer is the only bare line
    const t = await exec(
      ["sources", "discover", "prom", "--limit", "1"],
      [get("/api/v1/label/__name__/values", { ...HOUR, limit: "2" }, ok(names.slice(0, 2)))],
    );
    const tl = t.out.trimEnd().split("\n");
    expect(tl.filter((l) => !l.startsWith('"'))).toEqual(["truncated: true"]);
  });

  it("D-189: the 16 KiB cap is measured on the escaped output", async () => {
    const names = Array.from(
      { length: 400 },
      (_, i) => `${String(i).padStart(3, "0")}${"\u202e".repeat(60)}`,
    );
    const resp = [get("/api/v1/label/__name__/values", { ...HOUR, limit: "501" }, ok(names))];
    const j = await exec(["sources", "discover", "prom", "--json"], resp);
    expect(new TextEncoder().encode(j.out).length).toBeLessThanOrEqual(16384);
    const doc = JSON.parse(j.out) as { names: string[]; truncated: boolean };
    expect(doc.truncated).toBe(true);
    expect(doc.names.length).toBeLessThan(400);
    const h = await exec(["sources", "discover", "prom"], resp);
    expect(new TextEncoder().encode(h.out).length).toBeLessThanOrEqual(16384);
    expect(h.out.endsWith("truncated: true\n")).toBe(true);
  });

  it("jaeger operations with --service", async () => {
    const r = await exec(
      ["sources", "discover", "traces", "--kind", "operations", "--service", "svc-00", "--json"],
      [
        get("/api/v3/services", {}, { status: 200, bodyJson: { services: ["svc-00"] } }),
        get(
          "/api/v3/operations",
          { service: "svc-00" },
          { status: 200, bodyJson: { operations: [{ name: "GET /checkout" }] } },
        ),
      ],
    );
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toMatchObject({
      kind: "operations",
      service: "svc-00",
      names: ["GET /checkout"],
    });
  });

  it("stdout stays within 16 KiB: names are cut from the end and truncated is set", async () => {
    const names = Array.from(
      { length: 1000 },
      (_, i) => `${String(i).padStart(4, "0")}${"n".repeat(200)}`,
    );
    const resp = [get("/api/v1/label/__name__/values", { ...HOUR, limit: "1001" }, ok(names))];
    const j = await exec(["sources", "discover", "prom", "--limit", "1000", "--json"], resp);
    expect(j.code).toBe(0);
    expect(new TextEncoder().encode(j.out).length).toBeLessThanOrEqual(16384);
    const doc = JSON.parse(j.out) as { names: string[]; count: number; truncated: boolean };
    expect(doc.truncated).toBe(true);
    expect(doc.count).toBe(doc.names.length);
    expect(doc.names.length).toBeGreaterThan(60);
    expect(doc.names[0]?.startsWith("0000")).toBe(true);
    const h = await exec(["sources", "discover", "prom", "--limit", "1000"], resp);
    expect(new TextEncoder().encode(h.out).length).toBeLessThanOrEqual(16384);
    expect(h.out.endsWith("truncated: true\n")).toBe(true);
  });
});

describe("sources discover: failures", () => {
  const usage = async (argv: string[], detail: RegExp) => {
    const r = await exec([...argv, "--json"]);
    expect(r.code).toBe(2);
    const doc = JSON.parse(r.out) as {
      ok: boolean;
      diagnostics: Array<{ code: string; message: string }>;
    };
    expect(doc.ok).toBe(false);
    expect(doc.diagnostics[0]?.code).toBe("E_USAGE");
    expect(doc.diagnostics[0]?.message).toMatch(detail);
    r.fake.assertDone(); // nothing was sent
  };

  it("usage errors are E_USAGE (exit 2) before any request", async () => {
    await usage(["sources", "discover"], /needs a source name/);
    await usage(["sources", "discover", "a", "b"], /exactly one source name/);
    await usage(["sources", "discover", "prom", "--bogus", "1"], /unknown flag '--bogus'/);
    await usage(["sources", "discover", "prom", "--kind"], /--kind needs a value/);
    await usage(["sources", "discover", "prom", "--kind", "spans"], /--kind must be one of/);
    await usage(["sources", "discover", "prom", "--kind", "services"], /cannot discover services/);
    await usage(
      ["sources", "discover", "prom", "--limit", "0"],
      /--limit must be an integer from 1 to 1000/,
    );
    await usage(["sources", "discover", "prom", "--limit", "1001"], /--limit/);
    await usage(["sources", "discover", "prom", "--limit", "-3"], /--limit needs a value|--limit/);
    await usage(["sources", "discover", "prom", "--limit", "x"], /--limit/);
    await usage(["sources", "discover", "prom", "--from", "now-1h"], /together/);
    await usage(
      ["sources", "discover", "prom", "--from", "yesterday", "--to", "now"],
      /--from yesterday/,
    );
    await usage(["sources", "discover", "prom", "--from", "now", "--to", "now-1h"], /before --to/);
    await usage(
      ["sources", "discover", "prom", "--label", "x"],
      /only used with --kind label-values/,
    );
    await usage(["sources", "discover", "prom", "--kind", "label-values"], /needs --label/);
    await usage(["sources", "discover", "traces", "--kind", "operations"], /needs --service/);
    await usage(["sources", "discover", "traces", "--match", "x"], /not supported for jaeger/);
    await usage(["sources", "discover", "prom", "--match", "a", "--match", "b"], /given twice/);
    await usage(["sources", "discover", "prom", "--match", "a\u0007b"], /control characters/);
    await usage(
      ["sources", "discover", "traces", "--kind", "operations", "--service", ".."],
      /not be/,
    );
  });

  it("--help prints the usage and exits 0", async () => {
    const r = await exec(["sources", "discover", "--help"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("discover <source>");
    const j = await exec(["sources", "discover", "--help", "--json"]);
    expect(JSON.parse(j.out).usage[0]).toContain("discover <source>");
  });

  it("an unknown source is E_SOURCE_UNKNOWN (exit 1) with did-you-mean", async () => {
    const r = await exec(["sources", "discover", "prm", "--json"]);
    expect(r.code).toBe(1);
    expect(JSON.parse(r.out).diagnostics[0]).toMatchObject({
      code: "E_SOURCE_UNKNOWN",
      suggestion: expect.stringContaining("prom"),
    });
  });

  it("config errors are E_SOURCES_CONFIG (exit 2): missing file, credentials over plain http", async () => {
    writeFileSync(
      join(cwd, "miraviz.sources.json"),
      JSON.stringify({
        sources: {
          plain: {
            type: "prometheus",
            url: "http://prom.test",
            auth: { type: "bearer", tokenEnv: "MIRAVIZ_TOK" },
          },
        },
      }),
    );
    const p = await exec(["sources", "discover", "plain", "--json"]);
    expect(p.code).toBe(2);
    expect(JSON.parse(p.out).diagnostics[0]).toMatchObject({
      code: "E_SOURCES_CONFIG",
      pointer: "/sources/plain/url",
    });
    rmSync(join(cwd, "miraviz.sources.json"));
    const m = await exec(["sources", "discover", "prom", "--json"]);
    expect(m.code).toBe(2);
    expect(JSON.parse(m.out).diagnostics[0].code).toBe("E_SOURCES_CONFIG");
  });

  it("backend errors are F_* (exit 4) with discovery advice; the secret never reaches stdout or stderr", async () => {
    const interactions = [
      get(
        "/api/v1/label/__name__/values",
        { ...HOUR, limit: "501" },
        { status: 400, body: `bad token ${TOKEN}` },
      ),
      get(
        "/api/v1/label/__name__/values",
        { ...HOUR, limit: "501" },
        { status: 200, bodyJson: { status: "error", error: "response too large" } },
      ),
      get("/api/v1/label/__name__/values", { ...HOUR, limit: "501" }, { status: 401, body: "" }),
    ];
    const fake = createFakeFetch({ interactions });
    vi.stubGlobal("fetch", fake.fetch);
    const outs: string[] = [];
    const codes: number[] = [];
    for (const json of [true, false, true]) {
      let out = "";
      let err = "";
      codes.push(
        await run(
          ["sources", "discover", "prom", ...(json ? ["--json"] : [])],
          { out: (s) => (out += s), err: (s) => (err += s) },
          { cwd, env: { MIRAVIZ_TOK: TOKEN }, clock: { nowMs: () => NOW } },
        ),
      );
      outs.push(out + err);
    }
    expect(codes).toEqual([4, 4, 4]);
    expect(outs.join("")).not.toContain(TOKEN);
    expect(JSON.parse(outs[0] as string).diagnostics[0]).toMatchObject({
      code: "F_QUERY",
      message: "prom: query failed: bad token ***",
      suggestion: "check --match, --label and --service for this source type (see the query guide)",
    });
    expect(outs[1]).toMatch(/^error F_LIMIT #: prom: response exceeds backend limit/);
    expect(outs[1]).toContain("narrow the list with --match or a shorter --from/--to");
    expect(JSON.parse(outs[2] as string).diagnostics[0].code).toBe("F_AUTH");
    fake.assertDone();
  });

  it("an unreachable backend suggests sources test", async () => {
    const r = await exec(
      ["sources", "discover", "prom", "--json"],
      [
        get(
          "/api/v1/label/__name__/values",
          { ...HOUR, limit: "501" },
          { networkError: "ECONNREFUSED" },
        ),
      ],
    );
    expect(r.code).toBe(4);
    expect(JSON.parse(r.out).diagnostics[0]).toMatchObject({
      code: "F_UNREACHABLE",
      suggestion: "check the url and that the backend is running; miraviz sources test prom",
    });
  });
});

import { describe, expect, it, vi } from "vitest";
import { inspect } from "node:util";
import { failure, get, harness, sig } from "./helpers.js";
import { DEFAULT_LIMITS } from "@miraviz/core";
import { resolveSource } from "../src/index.js";
import { createSharedHttp } from "../src/http.js";
import { createFakeFetch, type Interaction } from "./harness/index.js";

const ok: Interaction = {
  request: { method: "GET", path: "/x" },
  response: { status: 200, body: "ok" },
};
const errAt = (status: number, extra: object = {}): Interaction => ({
  request: { method: "GET", path: "/x" },
  response: { status, ...extra },
});

describe("HttpClient: success path", () => {
  it("returns status, lower-case headers and body", async () => {
    const h = harness([{ ...ok, response: { status: 200, body: "hi", headers: { "X-A": "b" } } }]);
    const r = await h.http.request(get(), sig());
    expect(r.status).toBe(200);
    expect(new TextDecoder().decode(r.body)).toBe("hi");
    expect(r.headers["x-a"]).toBe("b");
    h.fake.assertDone();
  });

  it("builds the URL: prefix + encoded segments + sorted params", async () => {
    const h = harness(
      [
        {
          request: { method: "GET", path: "/prefix/a%20b/_search", query: { a: "1", b: "x y" } },
          response: { status: 200, body: "" },
        },
      ],
      { url: "http://backend.test:9000/prefix/" },
    );
    await h.http.request(
      { method: "GET", path: ["a b", "_search"], params: { b: "x y", a: "1" } },
      sig(),
    );
    expect(h.fake.calls[0]?.url.search).toBe("?a=1&b=x+y");
    h.fake.assertDone();
  });

  it("sends POST bodies and only Accept/Content-Type request headers", async () => {
    const h = harness([
      {
        request: {
          method: "POST",
          path: "/q",
          bodyForm: { query: "up" },
          headers: { "content-type": "application/x-www-form-urlencoded" },
        },
        response: { status: 200, body: "{}" },
      },
    ]);
    await h.http.request(
      {
        method: "POST",
        path: ["q"],
        body: "query=up",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
      },
      sig(),
    );
    h.fake.assertDone();
    const bad = await failure(
      h.http.request({ method: "GET", path: ["q"], headers: { Authorization: "x" } }, sig()),
    );
    expect(bad.code).toBe("F_QUERY");
  });
});

describe("§5.2.2 status mapping", () => {
  const cases: Array<[number, string]> = [
    [401, "F_AUTH"],
    [403, "F_AUTH"],
    [504, "F_TIMEOUT"],
    [400, "F_QUERY"],
    [404, "F_QUERY"],
    [405, "F_QUERY"],
    [422, "F_QUERY"],
    [408, "F_TIMEOUT"],
    [429, "F_LIMIT"],
    [500, "F_QUERY"],
    [502, "F_UNREACHABLE"],
    [503, "F_UNREACHABLE"],
    [301, "F_UNREACHABLE"],
    [302, "F_UNREACHABLE"],
    [307, "F_UNREACHABLE"],
  ];
  for (const [status, code] of cases) {
    it(`${status} -> ${code}`, async () => {
      const h = harness([errAt(status, { headers: { location: "http://evil.test/x" } })]);
      const e = await failure(h.http.request(get(), sig()));
      expect(e.code).toBe(code);
      expect(e.status).toBe(status);
      h.fake.assertDone();
    });
  }

  it("redirect names the host and is not followed", async () => {
    const h = harness(
      [errAt(302, { headers: { location: "http://evil.test/steal" } })],
      { auth: { type: "bearer", tokenEnv: "T" } },
      { T: "tok-secret-1" },
    );
    const e = await failure(h.http.request(get(), sig()));
    expect(e.message).toContain("redirect to evil.test not followed");
    expect(h.fake.calls).toHaveLength(1);
  });

  it("backend size refusals map to F_LIMIT", async () => {
    for (const body of [
      "exceeded maximum resolution of 11,000 points per timeseries",
      JSON.stringify({
        error: {
          type: "x",
          reason: "Result window is too large, from + size must be <= max_result_window",
        },
      }),
      "max entries limit per query exceeded, limit > max_entries_limit",
    ]) {
      const h = harness([errAt(400, { body })]);
      const e = await failure(h.http.request(get(), sig()));
      expect(e.code).toBe("F_LIMIT");
    }
  });

  it("413 takes the normal backend path: F_QUERY, or F_LIMIT only on a size-refusal body", async () => {
    const plain = harness([errAt(413)]);
    expect((await failure(plain.http.request(get(), sig()))).code).toBe("F_QUERY");
    const sized = harness([errAt(413, { body: "response too large" })]);
    expect((await failure(sized.http.request(get(), sig()))).code).toBe("F_LIMIT");
  });

  it("passes backend text through, cut to 300", async () => {
    const h = harness([
      errAt(400, { bodyJson: { status: "error", error: "bad expr " + "y".repeat(1000) } }),
    ]);
    const e = await failure(h.http.request(get(), sig()));
    expect(e.code).toBe("F_QUERY");
    expect(e.message).toContain("bad expr");
    expect(e.message.length).toBeLessThanOrEqual(300);
    expect(e.message.endsWith("…")).toBe(true);
  });

  it("extracts ES error.reason", async () => {
    const h = harness([
      errAt(400, { bodyJson: { error: { type: "parsing_exception", reason: "bad json" } } }),
    ]);
    const e = await failure(h.http.request(get(), sig()));
    expect(e.message).toContain("parsing_exception: bad json");
  });

  it("network errors -> F_UNREACHABLE", async () => {
    for (const code of ["ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "CERT_HAS_EXPIRED"]) {
      const h = harness([errAt(200, { networkError: code })]);
      const e = await failure(h.http.request(get(), sig()));
      expect(e.code).toBe("F_UNREACHABLE");
      expect(e.message).toContain(code);
      expect(e.message).toContain("backend.test:9000");
    }
  });

  it("an aborted caller signal -> F_UNREACHABLE (aborted)", async () => {
    const h = harness([errAt(200, { delayMs: 500 })]);
    const ac = new AbortController();
    const p = failure(h.http.request(get(), ac.signal));
    setTimeout(() => ac.abort(), 10);
    const e = await p;
    expect(e.code).toBe("F_UNREACHABLE");
    expect(e.message).toContain("aborted");
  });
});

describe("timeouts and size caps", () => {
  it("timeoutMs exceeded -> F_TIMEOUT", async () => {
    const h = harness([errAt(200, { delayMs: 1000, body: "late" })], { limits: { timeoutMs: 40 } });
    const t0 = Date.now();
    const e = await failure(h.http.request(get(), sig()));
    expect(e.code).toBe("F_TIMEOUT");
    expect(e.message).toContain("no response within 40 ms");
    expect(Date.now() - t0).toBeLessThan(800);
  });

  it("caps DECODED bytes: a gzip bomb of small wire size is refused", async () => {
    const bomb = {
      bodyRepeat: { text: "0", count: 8 * 1024 * 1024 },
      gzip: true,
      chunkSize: 65536,
    };
    const h = harness([errAt(200, bomb)], { limits: { maxResponseBytes: 1024 * 1024 } });
    const e = await failure(h.http.request(get(), sig()));
    expect(e.code).toBe("F_LIMIT");
    expect(e.message).toContain("1048576");
  });

  it("accepts a body exactly at the cap, in chunks", async () => {
    const h = harness([errAt(200, { bodyRepeat: { text: "a", count: 1000 }, chunkSize: 7 })], {
      limits: { maxResponseBytes: 1000 },
    });
    const r = await h.http.request(get(), sig());
    expect(r.body.byteLength).toBe(1000);
    const h2 = harness([errAt(200, { bodyRepeat: { text: "a", count: 1001 }, chunkSize: 7 })], {
      limits: { maxResponseBytes: 1000 },
    });
    expect((await failure(h2.http.request(get(), sig()))).code).toBe("F_LIMIT");
  });

  it("refuses an identity body whose content-length exceeds the cap without reading it", async () => {
    const h = harness([errAt(200, { body: "x", headers: { "content-length": "999999" } })], {
      limits: { maxResponseBytes: 10 },
    });
    expect((await failure(h.http.request(get(), sig()))).code).toBe("F_LIMIT");
  });

  it("a normal gzip response decodes", async () => {
    const h = harness([errAt(200, { bodyJson: { a: 1 }, gzip: true })]);
    const r = await h.http.request(get(), sig());
    expect(JSON.parse(new TextDecoder().decode(r.body))).toEqual({ a: 1 });
  });
});

function countingFetch(interactions: Interaction[]) {
  const fake = createFakeFetch({ interactions });
  const state = { inflight: 0, peak: 0 };
  const fetch = async (u: string, i: RequestInit): Promise<Response> => {
    state.inflight++;
    state.peak = Math.max(state.peak, state.inflight);
    try {
      return await fake.fetch(u, i);
    } finally {
      state.inflight--;
    }
  };
  return { fake, state, fetch };
}

describe("concurrency", () => {
  it("never exceeds maxConcurrency per source and serves everything", async () => {
    const interactions = Array.from({ length: 6 }, () => errAt(200, { delayMs: 30, body: "k" }));
    const c = countingFetch(interactions);
    const source = resolveSource(
      "s",
      { type: "loki", url: "http://backend.test:9000", limits: { maxConcurrency: 2 } },
      {},
    );
    const http = createSharedHttp({ fetch: c.fetch }).client(source);
    const rs = await Promise.all(interactions.map(() => http.request(get(), sig())));
    expect(rs.every((r) => r.status === 200)).toBe(true);
    expect(c.state.peak).toBe(2);
    c.fake.assertDone();
  });

  it("the queue is per source", async () => {
    const c = countingFetch([errAt(200, { delayMs: 30 }), errAt(200, { delayMs: 30 })]);
    const shared = createSharedHttp({ fetch: c.fetch });
    const def = {
      type: "loki",
      url: "http://backend.test:9000",
      limits: { maxConcurrency: 1 },
    } as const;
    const a = shared.client(resolveSource("a", def, {}));
    const b = shared.client(resolveSource("b", def, {}));
    await Promise.all([a.request(get(), sig()), b.request(get(), sig())]);
    expect(c.state.peak).toBe(2);
  });

  it("a queued request that is aborted leaves the queue", async () => {
    const h = harness([errAt(200, { delayMs: 100 })], { limits: { maxConcurrency: 1 } });
    const first = h.http.request(get(), sig());
    const ac = new AbortController();
    const second = failure(h.http.request(get(), ac.signal));
    ac.abort();
    expect((await second).code).toBe("F_UNREACHABLE");
    await first;
  });
});

describe("path validation", () => {
  const bad = [
    "logs/_delete_by_query?x=",
    "logs?x=1",
    "a#b",
    "..",
    ".",
    "",
    "a/b",
    "a\\b",
    "_delete_by_query?x=",
  ];
  for (const seg of bad) {
    it(`rejects segment ${JSON.stringify(seg)} and sends nothing`, async () => {
      const h = harness([]);
      const e = await failure(h.http.request({ method: "GET", path: ["ok", seg] }, sig()));
      expect(e.code).toBe("F_QUERY");
      expect(e.message).toContain("invalid path");
      expect(h.fake.calls).toHaveLength(0);
    });
  }
  it("encodes safe segments; 'a..b' is not '..'", async () => {
    const h = harness([{ request: { method: "GET", path: "/a..b/%25" }, response: { body: "" } }]);
    await h.http.request({ method: "GET", path: ["a..b", "%"] }, sig());
    h.fake.assertDone();
  });
  it("an empty path hits the source root", async () => {
    const h = harness([{ request: { method: "GET", path: "/" }, response: { body: "root" } }]);
    const r = await h.http.request({ method: "GET", path: [] }, sig());
    expect(new TextDecoder().decode(r.body)).toBe("root");
  });
});

describe("auth headers on the wire", () => {
  const env = { U: "alice", P: "p4ss-fake", T: "tok-fake-1", K: "key-fake-1" };
  const wire = async (def: Record<string, unknown>): Promise<Record<string, string>> => {
    const h = harness([ok], def, env);
    await h.http.request(get(), sig());
    return h.fake.calls[0]?.headers ?? {};
  };
  it("none", async () => {
    expect((await wire({}))["authorization"]).toBeUndefined();
  });
  it("basic", async () => {
    const hd = await wire({ auth: { type: "basic", userEnv: "U", passwordEnv: "P" } });
    expect(hd["authorization"]).toBe(`Basic ${Buffer.from("alice:p4ss-fake").toString("base64")}`);
  });
  it("bearer", async () => {
    expect((await wire({ auth: { type: "bearer", tokenEnv: "T" } }))["authorization"]).toBe(
      "Bearer tok-fake-1",
    );
  });
  it("apikey (elasticsearch)", async () => {
    const hd = await wire({ type: "elasticsearch", auth: { type: "apikey", keyEnv: "K" } });
    expect(hd["authorization"]).toBe("ApiKey key-fake-1");
  });
  it("static headers are sent", async () => {
    const hd = await wire({ headers: { "X-Scope-OrgID": "tenant1" } });
    expect(hd["x-scope-orgid"]).toBe("tenant1");
  });
});

describe("secret scrubbing", () => {
  const env = { U: "alice", P: "p4ss-fake", T: "tok-fake-SECRET" };
  it("backend echoing the bearer token in an error body", async () => {
    const h = harness(
      [
        errAt(400, {
          body: "invalid header: Authorization: Bearer tok-fake-SECRET (token tok-fake-SECRET)",
        }),
      ],
      { auth: { type: "bearer", tokenEnv: "T" } },
      env,
    );
    const e = await failure(h.http.request(get(), sig()));
    expect(e.message).not.toContain("tok-fake-SECRET");
    expect(e.message).toContain("***");
  });
  it("backend echoing basic auth (base64, user and password)", async () => {
    const b64 = Buffer.from("alice:p4ss-fake").toString("base64");
    const h = harness(
      [errAt(500, { bodyJson: { error: `bad creds Basic ${b64}; user alice pw p4ss-fake` } })],
      { auth: { type: "basic", userEnv: "U", passwordEnv: "P" } },
      env,
    );
    const e = await failure(h.http.request(get(), sig()));
    for (const s of [b64, "p4ss-fake"]) expect(e.message).not.toContain(s);
    expect(e.message).not.toMatch(/alice/);
  });
  it("catches JSON-escaped and URL-encoded echoes", async () => {
    const h = harness(
      [errAt(400, { body: 'echo {"t":"a\\"b c"} and a%22b%20c' })],
      { auth: { type: "bearer", tokenEnv: "T" } },
      { T: 'a"b c' },
    );
    const e = await failure(h.http.request(get(), sig()));
    expect(e.message).not.toContain("a%22b%20c");
    expect(e.message).not.toContain('a\\"b');
  });
  it("catches the Go-style JSON escaping of <, > and &", async () => {
    const h = harness(
      [errAt(400, { body: 'echo {"t":"a\\u003cb\\u0026c"} and {"t":"a\\u003Cb"}' })],
      { auth: { type: "bearer", tokenEnv: "T" } },
      { T: "a<b&c" },
    );
    const e = await failure(h.http.request(get(), sig()));
    expect(e.message).not.toContain("u003c");
    expect(e.message).not.toContain("u0026");
    expect(e.message).toContain("***");
  });
  it("a secret straddling the 300-char cut is scrubbed before cutting", async () => {
    const h = harness(
      [errAt(400, { body: "z".repeat(270) + "tok-fake-SECRET" })],
      { auth: { type: "bearer", tokenEnv: "T" } },
      env,
    );
    const e = await failure(h.http.request(get(), sig()));
    expect(e.message).not.toContain("tok-fa");
  });
  it("resolved source never reveals secrets via inspect, JSON or spread", () => {
    const s = resolveSource(
      "s",
      { type: "loki", url: "http://backend.test:9000", auth: { type: "bearer", tokenEnv: "T" } },
      env,
    );
    const dump = [
      inspect(s, { depth: 10, showHidden: true }),
      JSON.stringify(s),
      JSON.stringify({ ...s }),
      `${inspect(s)}`,
    ];
    for (const d of dump) expect(d).not.toContain("tok-fake-SECRET");
    expect(JSON.parse(JSON.stringify(s))).toEqual({ name: "s", type: "loki" });
    expect(inspect(s)).toContain("loki");
    expect(Object.getOwnPropertyNames(s).join()).not.toMatch(/header|secret|scrub|token/i);
  });
});

describe("untrusted backend text", () => {
  it("strips ANSI and bidi controls", async () => {
    const h = harness([errAt(400, { body: "\u001b[31mred\u001b[0m ‮evil‬ \u0007bell\r\nline2" })]);
    const e = await failure(h.http.request(get(), sig()));
    // eslint-disable-next-line no-control-regex
    expect(e.message).not.toMatch(/[\u001b‪-‮\u0007\r\n]/);
    expect(e.message).toContain("red evil bell line2");
  });
});

describe("path, limits and slots", () => {
  it("a lone surrogate in a path segment is F_QUERY invalid path, nothing sent", async () => {
    const h = harness([]);
    const e = await failure(h.http.request(get(["a\ud800b"]), sig()));
    expect(e.code).toBe("F_QUERY");
    expect(e.message).toContain("invalid path");
    expect(h.fake.calls).toHaveLength(0);
  });

  it("an undefined limits overlay key keeps the default (maxConcurrency never NaN)", () => {
    const s = resolveSource(
      "s",
      { type: "loki", url: "http://backend.test:9000", limits: { maxConcurrency: undefined } },
      {},
    );
    expect(s.limits.maxConcurrency).toBe(DEFAULT_LIMITS.maxConcurrency);
  });

  it("timeoutMs above the timer maximum still arms a real timer (no immediate firing)", async () => {
    const h = harness([errAt(200, { body: "fine", delayMs: 30 })], {
      limits: { timeoutMs: 2 ** 40 },
    });
    const r = await h.http.request(get(), sig());
    expect(r.status).toBe(200);
  });

  it("a timeout in the middle of the body -> F_TIMEOUT", async () => {
    const h = harness([errAt(200, { body: "abcdefgh", chunkSize: 2, chunkDelayMs: 60 })], {
      limits: { timeoutMs: 100 },
    });
    const e = await failure(h.http.request(get(), sig()));
    expect(e.code).toBe("F_TIMEOUT");
  });

  it("releases the concurrency slot after an error and after a timeout", async () => {
    const h = harness(
      [errAt(400, { body: "bad" }), errAt(200, { delayMs: 1000 }), errAt(200, { body: "third" })],
      { limits: { maxConcurrency: 1, timeoutMs: 40 } },
    );
    expect((await failure(h.http.request(get(), sig()))).code).toBe("F_QUERY");
    expect((await failure(h.http.request(get(), sig()))).code).toBe("F_TIMEOUT");
    const r = await h.http.request(get(), sig());
    expect(new TextDecoder().decode(r.body)).toBe("third");
    h.fake.assertDone();
  });
});

describe("Connect error codes (PR5, D-116)", () => {
  it.each([
    [429, "F_LIMIT", "resource_exhausted", "too many requests"],
    [408, "F_TIMEOUT", "deadline_exceeded", "took too long"],
  ])("%s prefixes the Connect code", async (status, code, connect, message) => {
    const h = harness([errAt(status, { body: JSON.stringify({ code: connect, message }) })]);
    const e = await failure(h.http.request(get(), sig()));
    expect(e.code).toBe(code);
    expect(e.message).toContain(`${connect}: ${message}`);
  });
  it("a 429 without a body still names the status", async () => {
    const h = harness([errAt(429)]);
    const e = await failure(h.http.request(get(), sig()));
    expect(e.code).toBe("F_LIMIT");
    expect(e.message).toContain("HTTP 429");
  });
  it("extraTimeoutMs is clamped to 60 s", async () => {
    vi.useFakeTimers();
    try {
      const x = harness(
        [
          {
            request: { method: "GET", path: "/x" },
            response: { status: 200, body: "ok", delayMs: 100_000 },
          },
        ],
        { limits: { timeoutMs: 50 } },
      );
      const p = failure(
        x.http.request({ method: "GET", path: ["x"], extraTimeoutMs: 1e12 }, sig()),
      );
      await vi.advanceTimersByTimeAsync(60_100);
      const e = await p;
      expect(e.code).toBe("F_TIMEOUT");
      expect(e.message).toContain("60050 ms");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("HttpRequest.extraTimeoutMs and trailingSlash (PR4)", () => {
  it("extraTimeoutMs extends the timeout for that request only", async () => {
    const x = harness(
      [
        {
          request: { method: "GET", path: "/x" },
          response: { status: 200, body: "ok", delayMs: 300 },
        },
      ],
      { limits: { timeoutMs: 50 } },
    );
    const res = await x.http.request({ method: "GET", path: ["x"], extraTimeoutMs: 1000 }, sig());
    expect(res.status).toBe(200);
    const y = harness(
      [
        {
          request: { method: "GET", path: "/x" },
          response: { status: 200, body: "ok", delayMs: 300 },
        },
      ],
      { limits: { timeoutMs: 50 } },
    );
    expect((await failure(y.http.request({ method: "GET", path: ["x"] }, sig()))).code).toBe(
      "F_TIMEOUT",
    );
  });

  it("trailingSlash appends a final slash to the path", async () => {
    const x = harness([{ request: { method: "GET", path: "/a/b/" }, response: { body: "ok" } }]);
    await x.http.request({ method: "GET", path: ["a", "b"], trailingSlash: true }, sig());
    x.fake.assertDone();
  });
});

import { describe, expect, it } from "vitest";
import { connectorHarness, createFakeFetch, loadFixture } from "./harness/index.js";
import { failure, get, sig } from "./helpers.js";

describe("fixture harness", () => {
  it("fails assertDone when a request differs (even if the client swallowed the throw)", async () => {
    const f = createFakeFetch({
      name: "t",
      interactions: [{ request: { method: "GET", path: "/a", query: { q: "1" } }, response: {} }],
    });
    await f
      .fetch("https://x.test/a?q=2", { method: "GET", redirect: "manual" })
      .catch(() => undefined);
    expect(() => f.assertDone()).toThrow(/query/);
  });
  it("fails assertDone when an interaction was never used", () => {
    const f = createFakeFetch({
      interactions: [{ request: { method: "GET", path: "/a" }, response: {} }],
    });
    expect(() => f.assertDone()).toThrow(/never used/);
  });
  it("checks headers (subset) and body forms", async () => {
    const f = createFakeFetch({
      interactions: [
        {
          request: {
            method: "POST",
            path: "/p",
            headers: { Accept: "application/json" },
            bodyJson: { a: 1 },
          },
          response: { bodyJson: { ok: true } },
        },
      ],
    });
    const bad = f.fetch("https://x.test/p", {
      method: "POST",
      body: '{"a":2}',
      headers: { accept: "application/json" },
      redirect: "manual",
    });
    await expect(bad).rejects.toThrow(/bodyJson|unexpected request/);
    expect(() => f.assertDone()).toThrow();
  });
  it("refuses non-test hosts and non-manual redirects (no real sockets)", async () => {
    const f = createFakeFetch({ interactions: [] });
    await expect(f.fetch("https://example.com/", { redirect: "manual" })).rejects.toThrow(
      /non-test host/,
    );
    await expect(f.fetch("https://x.test/", {})).rejects.toThrow(/manual/);
  });
  it("loads a JSON fixture with gzip + chunks", async () => {
    const h = connectorHarness({
      def: { type: "loki", url: "https://x.test", auth: { type: "bearer", tokenEnv: "T" } },
      env: { T: "fake-token" },
      fixture: loadFixture("example-labels"),
    });
    const r = await h.http.request(
      {
        method: "GET",
        path: ["loki", "api", "v1", "labels"],
        params: { limit: "5" },
        headers: { Accept: "application/json" },
      },
      sig(),
    );
    expect(JSON.parse(new TextDecoder().decode(r.body))).toEqual({
      status: "success",
      data: ["app", "env"],
    });
    h.fake.assertDone();
  });
  it("supports chunked bodies and works end to end via connectorHarness", async () => {
    const h = connectorHarness({
      def: { type: "loki", url: "https://x.test", auth: { type: "bearer", tokenEnv: "T" } },
      env: { T: "fake" },
      fixture: {
        interactions: [
          {
            request: { method: "GET", path: "/x" },
            response: { body: "abcdefghij", chunkSize: 3 },
          },
          { request: { method: "GET", path: "/y" }, response: { status: 500, body: "nope" } },
        ],
      },
    });
    const r = await h.http.request(get(["x"]), sig());
    expect(new TextDecoder().decode(r.body)).toBe("abcdefghij");
    expect((await failure(h.http.request(get(["y"]), sig()))).code).toBe("F_QUERY");
    expect(h.fake.calls[0]?.headers["authorization"]).toBe("Bearer fake");
    h.fake.assertDone();
  });
});

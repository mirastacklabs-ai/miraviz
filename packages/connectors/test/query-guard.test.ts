import { describe, expect, it } from "vitest";
import { CONNECTORS } from "../src/index.js";
import { fails, h, run } from "./trace-helpers.js";

// D-117: every connector rejects a non-object query as F_QUERY before any request (never a TypeError).
describe("non-object query guard", () => {
  for (const [type, connector] of Object.entries(CONNECTORS)) {
    it.each([null, "x", 5, ["a"]])(`${type}: query %j -> F_QUERY, no request`, async (q) => {
      const x = h(type, [], type === "elasticsearch" ? {} : {});
      const e = await fails(run(connector, x, q as never));
      expect(e.code).toBe("F_QUERY");
      expect(x.fake.calls).toHaveLength(0);
    });
  }
});

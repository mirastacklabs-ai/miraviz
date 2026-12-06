import { describe, expect, it } from "vitest";
import { isoOrSanitized } from "../src/metric.js";

describe("isoOrSanitized is timezone independent (P5 Q01)", () => {
  const inputs = [
    "2024-01-01T00:00:00",
    "2024-01-01 00:00:00",
    "Jan 1 2024 10:00",
    "2024-01-01T00:00:00Z",
    "2024-01-01T02:00:00+02:00",
    "2024-01-01",
  ];
  it("gives the same text under different TZ values", () => {
    const prev = process.env["TZ"];
    const run = (tz: string) => {
      process.env["TZ"] = tz;
      return inputs.map(isoOrSanitized);
    };
    try {
      const a = run("UTC");
      expect(run("Pacific/Kiritimati")).toEqual(a);
      expect(run("America/St_Johns")).toEqual(a);
      expect(a[3]).toBe("2024-01-01T00:00:00.000Z");
      expect(a[4]).toBe("2024-01-01T00:00:00.000Z");
      expect(a[5]).toBe("2024-01-01T00:00:00.000Z");
    } finally {
      if (prev === undefined) delete process.env["TZ"];
      else process.env["TZ"] = prev;
    }
  });
});

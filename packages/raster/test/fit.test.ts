// C3c Q06 (D-150): the zoom is checked against the pixmap resvg allocates, ceil(w*z) x ceil(h*z), not w*h*z^2.
import { describe, expect, it } from "vitest";
import { fitZoom, pixmapSize } from "../src/fit.js";

const SIDE = 16_384;
const PIXELS = 64 * 1024 * 1024;

describe("fitZoom", () => {
  it("keeps the requested scale when the ceiled pixmap fits", () => {
    expect(fitZoom(1000, 600, 2)).toBe(2);
    expect(fitZoom(8192, 4, 2)).toBe(2);
  });

  it("refuses an image over the caps at scale 1", () => {
    for (const [w, h] of [
      [40000, 10],
      [17000, 10],
      [9000, 9000],
      [16384.5, 1],
    ] as const) {
      expect(fitZoom(w, h, 2), `${w}x${h}`).toBeNull();
    }
  });

  it("lowers the zoom until the ceiled pixmap is within 64 Mpx and 16 384 px a side", () => {
    // w*h*z^2 fits for the D-150 formula's zoom, but ceil(w*z)*ceil(h*z) did not (67 118 700 / 67 119 910 px)
    for (const [w, h, s] of [
      [2365, 7096, 2],
      [4113, 16313, 2],
      [1000, 10186, 2],
      [3.3, 9999.7, 8],
    ] as const) {
      const z = fitZoom(w, h, s) as number;
      expect(z, `${w}x${h}`).not.toBeNull();
      expect(z).toBeLessThanOrEqual(s);
      expect(Math.round(z * 1e4)).toBe(z * 1e4); // 4 decimals, deterministic
      const [pw, ph] = pixmapSize(w, h, z);
      expect(pw).toBeLessThanOrEqual(SIDE);
      expect(ph).toBeLessThanOrEqual(SIDE);
      expect(pw * ph).toBeLessThanOrEqual(PIXELS);
      expect(fitZoom(w, h, s)).toBe(z);
    }
  });
});

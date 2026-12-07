// D-81/D-150: the zoom handed to resvg. resvg rounds the scaled size to the nearest pixel, so the pixmap is at most
// ceil(w*z) x ceil(h*z); that bound (not w*h*z^2) is what must stay within the caps. Pure arithmetic: deterministic.

/** Per side and total pixels after scaling (resvg-wasm runs in a wasm32 heap). */
export const SIDE_MAX = 16_384;
export const PIXELS_MAX = 64 * 1024 * 1024;

/** Upper bound of the pixmap resvg allocates for an intrinsic `w` x `h` at zoom `z`. */
export function pixmapSize(w: number, h: number, z: number): [number, number] {
  return [Math.ceil(w * z), Math.ceil(h * z)];
}

function fits(w: number, h: number, z: number): boolean {
  const [pw, ph] = pixmapSize(w, h, z);
  return pw <= SIDE_MAX && ph <= SIDE_MAX && pw * ph <= PIXELS_MAX;
}

/** `scale` is a maximum. Returns it when the pixmap fits; else the D-150 estimate
 *  `min(scale, 16 383 / max(w, h), sqrt((64 Mpx - 1) / (w*h)))` floored to 4 decimals, then lowered by 0.0001 until the
 *  ceiled pixmap fits. Null when the image is over the caps at scale 1 (E_OUTPUT_TOO_LARGE). */
export function fitZoom(w: number, h: number, scale: number): number | null {
  if (!fits(w, h, 1)) return null;
  if (fits(w, h, scale)) return scale;
  const est = Math.min(
    scale,
    (SIDE_MAX - 1) / Math.max(w, h),
    Math.sqrt((PIXELS_MAX - 1) / (w * h)),
  );
  let k = Math.floor(est * 1e4); // zoom in units of 0.0001
  while (k > 1 && !fits(w, h, k / 1e4)) k--;
  return k / 1e4;
}

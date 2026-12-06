import type { DetectFormatFn } from "@miraviz/core";
import { ADAPTERS } from "./registry.js";

/** First adapter whose `detect` accepts the head wins; null → E_FORMAT_UNKNOWN. */
export const detectFormat: DetectFormatFn = (input) => {
  for (const a of ADAPTERS) {
    let hit = false;
    try {
      hit = a.detect(input);
    } catch {
      hit = false;
    }
    if (hit) return a.format;
  }
  return null;
};

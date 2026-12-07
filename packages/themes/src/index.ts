import light from "../light.json" with { type: "json" };
import dark from "../dark.json" with { type: "json" };
import type { ThemeName, ThemeTokens } from "./types.js";

export type { NormalizedLevel, ThemeName, ThemeTokens } from "./types.js";

function deepFreeze<T>(v: T): T {
  if (v !== null && typeof v === "object" && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const x of Object.values(v)) deepFreeze(x);
  }
  return v;
}

/** Deep-frozen: the token sets are shared by every renderer. */
export const themes: Readonly<Record<ThemeName, ThemeTokens>> = deepFreeze({
  light: light as ThemeTokens,
  dark: dark as ThemeTokens,
});

export function getTheme(name: ThemeName): ThemeTokens {
  const t = themes[name];
  if (t === undefined) throw new RangeError(`unknown theme "${String(name)}"`);
  return t;
}

/** C2-Q09: a token value that could end a declaration, a rule or the `<style>` element is refused. */
const SAFE_CSS_VALUE = /^[^<>{};\\]*$/;

function cssValue(v: string | number): string {
  if (typeof v === "number") return `${v}px`;
  if (!SAFE_CSS_VALUE.test(v))
    throw new RangeError("theme token value contains a forbidden character");
  return v;
}

/** `:root{--mv-<group>-<key>:<value>;…}` with groups and keys in sorted order; arrays as `--mv-palette-0…9`. */
export function themeCss(t: ThemeTokens): string {
  const decls: Array<[string, string]> = [];
  const walk = (prefix: string, v: unknown): void => {
    if (Array.isArray(v)) {
      v.forEach((x, i) => walk(`${prefix}-${i}`, x));
    } else if (v !== null && typeof v === "object") {
      for (const k of Object.keys(v).sort()) {
        walk(`${prefix}-${k}`, (v as Record<string, unknown>)[k]);
      }
    } else if (typeof v === "string" || typeof v === "number") {
      decls.push([prefix, cssValue(v)]);
    }
  };
  for (const k of Object.keys(t).sort()) {
    if (k === "name") continue;
    walk(`--mv-${k}`, (t as unknown as Record<string, unknown>)[k]);
  }
  return `:root{${decls.map(([k, v]) => `${k}:${v};`).join("")}}`;
}

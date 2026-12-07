// D-131 / C3 Q03: the UTF-8 byte length of canonicalJson(v), computed without building any string, with an early exit.
// Mirrors core's `canon` (format.ts) rule for rule: sorted keys, `undefined`/function/symbol members omitted (array
// slots become `null`), `toJSON` honoured, -0 → 0, non-finite numbers and bigint throw TypeError.

/** UTF-8 bytes of JSON.stringify(s) for a string, quotes included, without building it. */
export function jsonStringBytes(s: string): number {
  let n = 2;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20) {
      // \b \t \n \f \r are two bytes; other control characters are \u00XX
      n += c === 8 || c === 9 || c === 10 || c === 12 || c === 13 ? 2 : 6;
    } else if (c === 0x22 || c === 0x5c) n += 2;
    else if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      const d = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
      if (d >= 0xdc00 && d <= 0xdfff) {
        n += 4;
        i++;
      } else n += 6; // lone high surrogate: \udXXX
    } else if (c >= 0xdc00 && c <= 0xdfff)
      n += 6; // lone low surrogate
    else n += 3;
  }
  return n;
}

/** Thrown internally to stop the walk once the running size passes the limit. */
class Over {
  constructor(readonly bytes: number) {}
}

/** The UTF-8 byte length of `canonicalJson(v)`, or, once the running count passes `limit`, some count > `limit`
 *  (the walk stops there, so its cost is O(limit) plus the values visited). Throws TypeError where canonicalJson
 *  would. Shared sub-values are counted at every occurrence, as serialization repeats them. */
export function canonicalJsonBytes(v: unknown, limit: number): number {
  let total = 0;
  let work = 0; // keys and array slots visited, omitted ones included (C3a re-review Q05b)
  const add = (n: number): void => {
    total += n;
    if (total > limit) throw new Over(total);
  };
  const step = (): void => {
    if (++work > limit) throw new Over(Math.max(total, limit + 1));
  };
  /** `x` after its toJSON results, one call per step as canon recurses on them (a self-returning toJSON overflows
   *  the stack, a RangeError, as in canonicalJson; C3a re-review Q05a). */
  const resolved = (x: unknown): unknown =>
    x !== null && typeof x === "object" && typeof (x as { toJSON?: unknown }).toJSON === "function"
      ? resolved((x as { toJSON: () => unknown }).toJSON())
      : x;
  const omitted = (x: unknown): boolean =>
    x === undefined || typeof x === "function" || typeof x === "symbol";
  /** Adds the bytes of `x` (already resolved, not omitted). */
  const walk = (x: unknown): void => {
    if (x === null) return add(4);
    switch (typeof x) {
      case "string":
        return add(jsonStringBytes(x));
      case "boolean":
        return add(x ? 4 : 5);
      case "number":
        if (!Number.isFinite(x)) throw new TypeError(`canonicalJson: non-finite number ${x}`);
        return add(Object.is(x, -0) ? 1 : String(x).length);
      case "bigint":
        throw new TypeError("canonicalJson: bigint is not allowed");
    }
    if (Array.isArray(x)) {
      add(2 + Math.max(0, x.length - 1));
      for (const item of x) {
        step();
        const r = resolved(item);
        if (omitted(r)) add(4);
        else walk(r);
      }
      return;
    }
    const rec = x as Record<string, unknown>;
    add(2);
    let members = 0;
    for (const k of Object.keys(rec)) {
      step();
      const r = resolved(rec[k]);
      if (omitted(r)) continue;
      if (members++ > 0) add(1);
      add(jsonStringBytes(k) + 1);
      walk(r);
    }
  };
  try {
    const r = resolved(v);
    if (omitted(r)) throw new TypeError("canonicalJson: value is not serializable");
    walk(r);
  } catch (e) {
    if (e instanceof Over) return e.bytes;
    throw e;
  }
  return total;
}

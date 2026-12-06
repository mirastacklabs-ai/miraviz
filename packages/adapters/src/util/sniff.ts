// Tolerant prefix scan of a JSON head (contracts §5.1.1: "key sniffing on the ≤ 64 KiB head may use a tolerant
// prefix scan"). Pure, synchronous, never throws.

export interface Sniff {
  root: "object" | "array" | "other";
  /** Dotted key paths of object members seen in the head (objects only, not through arrays), to depth 4.
   *  The value is the string value for string members, else null. First occurrence wins. */
  keys: Map<string, string | null>;
  /** True when the whole document fits in the head and was scanned to its end. */
  complete: boolean;
}

interface Frame {
  obj: boolean;
  /** Key path of this container; null inside an array. */
  path: string[] | null;
}

const MAX_PATH = 4;

function isWs(c: number): boolean {
  return c === 32 || c === 9 || c === 10 || c === 13;
}

export function sniffJson(text: string): Sniff {
  const keys = new Map<string, string | null>();
  const n = text.length;
  let i = 0;
  if (text.charCodeAt(0) === 0xfeff) i++;
  while (i < n && isWs(text.charCodeAt(i))) i++;
  const c0 = text[i];
  const root = c0 === "{" ? "object" : c0 === "[" ? "array" : "other";
  const result = (complete: boolean): Sniff => ({ root, keys, complete });
  if (root === "other") return result(false);

  /** Reads a JSON string starting at the quote at `i`; null when it is cut off. */
  const readString = (): string | null => {
    let j = i + 1;
    let esc = false;
    for (; j < n; j++) {
      const c = text.charCodeAt(j);
      if (esc) esc = false;
      else if (c === 92) esc = true;
      else if (c === 34) break;
    }
    if (j >= n) return null;
    const raw = text.slice(i, j + 1);
    i = j + 1;
    try {
      return JSON.parse(raw) as string;
    } catch {
      return "";
    }
  };

  const stack: Frame[] = [{ obj: root === "object", path: root === "object" ? [] : null }];
  i++;
  while (stack.length > 0) {
    while (i < n && isWs(text.charCodeAt(i))) i++;
    if (i >= n) return result(false);
    const f = stack[stack.length - 1] as Frame;
    const ch = text[i];
    if (ch === ",") {
      i++;
      continue;
    }
    if (ch === (f.obj ? "}" : "]")) {
      stack.pop();
      i++;
      continue;
    }
    if (ch === "}" || ch === "]") return result(false); // mismatched closer: malformed
    let path: string[] | null = null;
    if (f.obj) {
      if (ch !== '"') return result(false);
      const key = readString();
      if (key === null) return result(false);
      while (i < n && isWs(text.charCodeAt(i))) i++;
      if (text[i] !== ":") return result(false);
      i++;
      while (i < n && isWs(text.charCodeAt(i))) i++;
      if (i >= n) return result(false);
      path = f.path !== null && f.path.length < MAX_PATH ? [...f.path, key] : null;
    }
    const v = text[i];
    const record = (value: string | null): void => {
      if (path === null) return;
      const k = path.join(".");
      if (!keys.has(k)) keys.set(k, value);
    };
    if (v === "{" || v === "[") {
      record(null);
      stack.push({ obj: v === "{", path: f.obj && path !== null ? path : null });
      i++;
    } else if (v === '"') {
      const s = readString();
      if (s === null) return result(false);
      record(s);
    } else {
      let j = i;
      while (j < n) {
        const c = text.charCodeAt(j);
        if (c === 44 || c === 125 || c === 93 || isWs(c)) break;
        j++;
      }
      if (j >= n || j === i) return result(false); // cut off, or no byte consumed (guarantees progress)
      i = j;
      record(null);
    }
  }
  return result(true);
}
